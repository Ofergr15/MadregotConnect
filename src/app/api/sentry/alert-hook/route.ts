import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { SENTRY_ALERT_KEY_PREFIX, alertBody, issueFromPayload, verifySentrySignature, withinWindow } from '@/lib/sentry-alert/hook';
import { pushToOwner } from '@/lib/patrick/watchdog';

export const dynamic = 'force-dynamic';

// POST /api/sentry/alert-hook — Sentry alert webhook → ONE push to the owner (Q-108).
// Gate: Sentry-Hook-Signature (HMAC-SHA256 of the raw body, secret SENTRY_WEBHOOK_SECRET);
// unset secret or bad signature → 401 and nothing happens. The recipient is fixed in
// pushToOwner (the super-user's own devices) — nothing in the request can choose it.
// Text is generic ("תקלה בשרת: <short id>"): no stack, message or user data leaves Sentry here.
// At most one push per issue per 10 minutes (app_settings `sentry_alert:<issue>`).
export async function POST(request: Request) {
  const raw = await request.text();
  if (!verifySentrySignature(raw, request.headers.get('sentry-hook-signature'), process.env.SENTRY_WEBHOOK_SECRET)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  let body: unknown = null;
  try { body = JSON.parse(raw); } catch { return NextResponse.json({ ok: true, skipped: 'unparsable' }); }
  const issue = issueFromPayload(body);
  if (!issue) return NextResponse.json({ ok: true, skipped: 'no-issue' });

  const db = createServerClient();
  const key = `${SENTRY_ALERT_KEY_PREFIX}${issue.key}`;
  const now = new Date();
  const { data: row } = await db.from('app_settings').select('value').eq('key', key).maybeSingle();
  if (withinWindow((row as { value?: string } | null)?.value, now.getTime())) {
    return NextResponse.json({ ok: true, skipped: 'rate-limited' });
  }
  // Stamp first: a failed push must not turn into a push per webhook retry.
  const { error } = await db.from('app_settings').upsert({ key, value: now.toISOString() }, { onConflict: 'key' });
  if (error) return NextResponse.json({ ok: true, skipped: 'state-unwritable' });

  const sent = await pushToOwner(db, 'sentry.alert-hook', (locale) => ({
    kind: 'patrick', ...alertBody(issue.shortId, locale), url: '/patrick', tag: `sentry-${issue.key}`,
  }), 'exempt');
  return NextResponse.json({ ok: true, sent });
}
