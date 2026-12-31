import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { SENTRY_ALERT_KEY_PREFIX, issueFromPayload, stampOf, verifySentrySignature, withinWindow } from '@/lib/sentry-alert/hook';
import { alertFacts, alertText } from '@/lib/sentry-alert/describe';
import { monitorLink } from '@/lib/sentry-alert/monitor-page';
import { notifyOwnerAlert } from '@/lib/email/owner-alert';
import { pushToOwner } from '@/lib/patrick/watchdog';
import { asOwnHook } from '@/lib/sentry/own-hook';

export const dynamic = 'force-dynamic';

// POST /api/sentry/alert-hook: a Sentry alert, sent to the owner alone as a push AND a mail (owner's ask, 31.12).
// Gate: Sentry-Hook-Signature (HMAC-SHA256 of the raw body, secret SENTRY_WEBHOOK_SECRET);
// unset secret or bad signature → 401 and nothing happens. The recipient is fixed (the super-user's own devices in
// pushToOwner, their address in notifyOwnerAlert): nothing in the request can choose it.
// The text is made of fixed words, the level, the version and the short id (lib/sentry-alert/describe): no stack,
// message or user data leaves Sentry here. At most one per issue and urgency per 10 minutes (app_settings
// `sentry_alert:<issue>`). When that can't be read or written the database is down, which is when the owner needs it
// most: the mail still goes, and Resend's own key keeps it to one per 10 minutes.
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

  const facts = alertFacts(body);
  const now = new Date();
  const mail = () => notifyOwnerAlert({ facts, issue, at: now });

  const db = createServerClient({ shortReads: true });
  const key = `${SENTRY_ALERT_KEY_PREFIX}${issue.key}`;
  const { data: row, error: unread } = await db.from('app_settings').select('value').eq('key', key).maybeSingle();
  // Not read is not "never sent": without the time of the last one there is no limit on the next push.
  if (unread) return NextResponse.json({ ok: true, skipped: 'state-unreadable', mailed: await mail() });
  if (withinWindow((row as { value?: string } | null)?.value, now.getTime(), facts.level)) {
    return NextResponse.json({ ok: true, skipped: 'rate-limited' });
  }
  // Stamp first: a failed send must not turn into one per webhook retry.
  const { error } = await db.from('app_settings').upsert({ key, value: stampOf(now.toISOString(), facts.level) }, { onConflict: 'key' });
  if (error) return NextResponse.json({ ok: true, skipped: 'state-unwritable', mailed: await mail() });

  // Side by side: neither waits for the other, and one that fails does not stop the other.
  const [sent, mailed] = await Promise.all([
    pushToOwner(db, 'sentry.alert-hook', (locale) => ({
      kind: 'patrick', ...alertText(facts, issue.shortId, locale), url: monitorLink(issue.key), tag: `sentry-${issue.key}`,
    }), 'exempt'),
    mail(),
  ]);
  return NextResponse.json({ ok: true, sent, mailed });
}
