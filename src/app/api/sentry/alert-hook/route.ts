import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { SENTRY_ALERT_KEY_PREFIX, alertBody, issueFromPayload, verifySentrySignature, withinWindow } from '@/lib/sentry-alert/hook';
import { pushToOwner } from '@/lib/patrick/watchdog';
import { asOwnHook } from '@/lib/sentry/own-hook';

export const dynamic = 'force-dynamic';

// POST /api/sentry/alert-hook — Sentry alert webhook → ONE push to the owner (Q-108).
// Gate: Sentry-Hook-Signature (HMAC-SHA256 of the raw body, secret SENTRY_WEBHOOK_SECRET);
// unset secret or bad signature → 401 and nothing happens. The recipient is fixed in
// pushToOwner (the super-user's own devices) — nothing in the request can choose it.
// Text is generic ("תקלה בשרת: <short id>"): no stack, message or user data leaves Sentry here.
// At most one push per issue per 10 minutes (app_settings `sentry_alert:<issue>`).
//
// It never fails out loud: an error here would itself be an alert, and call it again (lib/sentry/own-hook).
// A signed alert it could not handle is answered 200 `skipped` with one log line; the 401 stays a 401.
export async function POST(request: Request) {
  return asOwnHook(async () => {
    try {
      return await handle(request);
    } catch (err) {
      console.warn('[sentry-hook] alert not handled:', (err as { name?: unknown } | null)?.name ?? 'Error');
      return NextResponse.json({ ok: true, skipped: 'failed' });
    }
  });
}

async function handle(request: Request): Promise<Response> {
  let raw: string;
  // The caller hung up while sending: nothing was verified, so nothing is done.
  try { raw = await request.text(); } catch { return NextResponse.json({ error: 'unreadable', code: 'bad_request' }, { status: 400 }); }
  const secret = process.env.SENTRY_WEBHOOK_SECRET;
  if (!verifySentrySignature(raw, request.headers.get('sentry-hook-signature'), secret)) {
    // Which of the two it was, for whoever sets it up. Never the signature or the body.
    console.warn('[sentry-hook] refused:', secret?.trim() ? 'signature does not match' : 'SENTRY_WEBHOOK_SECRET is not set');
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  let body: unknown = null;
  try { body = JSON.parse(raw); } catch { return NextResponse.json({ ok: true, skipped: 'unparsable' }); }
  const issue = issueFromPayload(body);
  if (!issue) return NextResponse.json({ ok: true, skipped: 'no-issue' });

  const db = createServerClient();
  const key = `${SENTRY_ALERT_KEY_PREFIX}${issue.key}`;
  const now = new Date();
  const { data: row, error: unread } = await db.from('app_settings').select('value').eq('key', key).maybeSingle();
  // Not read is not "never pushed": without the time of the last one there is no limit on the next.
  if (unread) return NextResponse.json({ ok: true, skipped: 'state-unreadable' });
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
