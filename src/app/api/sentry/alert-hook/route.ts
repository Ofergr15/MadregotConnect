import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { SENTRY_ALERT_KEY_PREFIX, alertBody, isWebError, issueFromPayload, verifySentrySignature, withinWindow } from '@/lib/sentry-alert/hook';
import { pushToOwner } from '@/lib/patrick/watchdog';

export const dynamic = 'force-dynamic';

// POST /api/sentry/alert-hook — Sentry alert webhook → ONE push to the owner (Q-108).
// Gate: Sentry-Hook-Signature (HMAC-SHA256 of the raw body, secret SENTRY_WEBHOOK_SECRET);
// unset secret or bad signature → 401 and nothing happens. The recipient is fixed in
// pushToOwner (the super-user's own devices) — nothing in the request can choose it.
// Only errors of the web project push (isWebError): no performance issues, no iOS project.
// Text is generic ("תקלה בשרת: <short id>", no id when Sentry sent no short id): no stack,
// message or user data leaves Sentry here.
// At most one push per issue per 10 minutes (app_settings `sentry_alert:<issue>`), to the
// owner's native devices, or to his web subscriptions when no native device took it.
export async function POST(request: Request) {
  const raw = await request.text();
  if (!verifySentrySignature(raw, request.headers.get('sentry-hook-signature'), process.env.SENTRY_WEBHOOK_SECRET)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  let body: unknown = null;
  try { body = JSON.parse(raw); } catch { return NextResponse.json({ ok: true, skipped: 'unparsable' }); }
  if (!isWebError(body)) return NextResponse.json({ ok: true, skipped: 'filtered' });
  const issue = issueFromPayload(body);
  if (!issue) return NextResponse.json({ ok: true, skipped: 'no-issue' });

  const db = createServerClient();
  const key = `${SENTRY_ALERT_KEY_PREFIX}${issue.key}`;
  const now = new Date();
  const { data: row, error: readError } = await db.from('app_settings').select('value').eq('key', key).maybeSingle();
  if (readError) return NextResponse.json({ ok: true, skipped: 'state-unreadable' });
  const last = (row as { value: string } | null)?.value;
  if (withinWindow(last, now.getTime())) return NextResponse.json({ ok: true, skipped: 'rate-limited' });

  // Stamp first: a failed push must not turn into a push per webhook retry. The stamp is also the
  // claim: an issue webhook and an alert webhook can arrive for one issue at the same moment, and
  // only the request that inserts the row (or replaces the value it read) may push.
  const value = now.toISOString();
  if (last === undefined) {
    const { error } = await db.from('app_settings').insert({ key, value });
    if (error) return NextResponse.json({ ok: true, skipped: error.code === '23505' ? 'rate-limited' : 'state-unwritable' });
  } else {
    const { data: claimed, error } = await db.from('app_settings').update({ value }).eq('key', key).eq('value', last).select('key');
    if (error) return NextResponse.json({ ok: true, skipped: 'state-unwritable' });
    if (!claimed?.length) return NextResponse.json({ ok: true, skipped: 'rate-limited' });
  }

  const sent = await pushToOwner(db, 'sentry.alert-hook', (locale) => ({
    kind: 'patrick', ...alertBody(issue.shortId, locale), url: '/patrick', tag: `sentry-${issue.key}`,
  }), 'exempt', 'native-first');
  return NextResponse.json({ ok: true, sent });
}
