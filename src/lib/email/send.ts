import { createServerClient } from '@/lib/supabase/server';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { readEmailConfig } from './config';
import { isDevSurface } from '@/lib/dev-api-allowlist';
import { activeTransport } from './transport';

/**
 * THE ONE PLACE AN EMAIL LEAVES THIS APP.
 *
 * ── THE BUG THIS REPLACES ──────────────────────────────────────────────────────────
 * `resend.emails.send()` does NOT throw when the API refuses. It RESOLVES with
 * `{ data: null, error }`. Eight call sites awaited it, none read `error`, and each
 * one decided success by "nothing threw". So on 2026-09-06 an approval reported
 * `emailed: true` about a person who was never written to, and the club's whole
 * launch would have gone out to nobody.
 *
 * Three rules follow from that, and they are the entire design of this file:
 *
 *   1. **A result, not an exception.** Every send returns a discriminated
 *      `SendResult`. There is no way to call this and accidentally treat a refusal as
 *      success, because there is no path that returns nothing.
 *   2. **It never throws.** A mail is always secondary to the thing that triggered
 *      it — an approval is already committed by the time we get here, and a Resend
 *      outage must not roll it back or 500 the request. Callers that care read `ok`.
 *   3. **Every attempt is recorded.** `email_log` (migration 096) outlives the HTTP
 *      response, so "did that person ever get their link" stays answerable, and
 *      Resend's webhook can come back later and say it bounced.
 *
 * ⚠️ Logging must never be able to break a send. Every write here is wrapped and
 * swallowed — including the 42P01 you get before migration 096 is pasted into the SQL
 * editor, since migrations in this repo are applied by hand.
 */

/** What our own call did. See migration 096 for the provider-observed states. */
export type SendStatus = 'skipped' | 'refused' | 'failed' | 'sent';

export type SendResult =
  | { ok: true; status: 'sent'; providerId: string | null; logId: string | null }
  | {
      ok: false;
      status: 'skipped' | 'refused' | 'failed';
      /** Machine code: 'email-not-configured', or Resend's own error name. */
      code: string;
      /** Human-readable, and safe to show staff. Never a secret. */
      reason: string;
      logId: string | null;
    };

export interface OutboundEmail {
  /** Stable key for grouping and counting — not the subject, which is prose. */
  template: string;
  to: string | string[];
  subject: string;
  html: string;
  /** The same message as plain text, sent beside the HTML. */
  text?: string;
  /** Optional back-references so a person's mail history is one query. */
  athleteId?: string | null;
  signupRequestId?: string | null;
  /** The academy funnel card this mail was about (migration 126). */
  candidateId?: string | null;
  /** A display name to send under instead of the configured one. The ADDRESS is
   *  always the configured sender — only a verified domain may send. */
  fromName?: string | null;
  /** Where a reply goes. Unset, it goes to the sending address, which nobody reads. */
  replyTo?: string | null;
  /** The same key with the same message is delivered once (Resend, 24 hours): for a caller that may send it again. */
  idempotencyKey?: string;
  /** Log the send without the address: a stranger's stays with nobody (lib/join-flow). */
  logNoAddress?: boolean;
}

/** `Name <addr>` with the configured address and another display name. */
export function senderWithName(from: string, name?: string | null): string {
  const clean = (name || '').replace(/["<>\r\n]/g, '').trim();
  if (!clean) return from;
  const address = from.match(/<([^>]+)>/)?.[1] ?? from.trim();
  return `${clean} <${address}>`;
}

/**
 * Normalise the address list.
 *
 * The comma split is a real fix, not defensiveness: the academy report route builds
 * its recipients with `recipients.join(', ')` (a nodemailer habit — that library
 * parses a comma list, Resend does not), so a second configured recipient produced
 * one malformed address and a refused send. Splitting here means every caller can
 * pass whichever shape is natural.
 */
function recipients(to: string | string[]): string[] {
  return (Array.isArray(to) ? to : [to])
    .flatMap(a => String(a).split(','))
    .map(a => a.trim())
    .filter(Boolean);
}

/**
 * A synthetic sign-in address, which is not an address at all.
 *
 * Login is Strava-only, so a member who never typed an email has
 * `strava_<id>@strava.madregot.local` on their row — and callers pass
 * `athlete.email` straight through. Resend refuses it, correctly, which showed up
 * as a REFUSED approval mail: a red line in email_log and `ok: false` for an
 * approval that was in fact fine. Nothing was ever going to arrive, because there
 * is no inbox behind that address; the push notification is that person's channel.
 *
 * Dropped here rather than at each of the eight call sites, for the same reason
 * everything else about sending lives in this file.
 */
/**
 * On the dev surface (the u21-personal-coach preview, `lib/dev-api-allowlist.ts`) mail goes ONLY to
 * the controlled test identities listed in MC_DEV_MAIL_ALLOW; everyone else (staff inboxes included)
 * is skipped as `dev-surface-guard`. No list → no mail at all (fail closed). Production, other
 * previews and local dev are unaffected.
 */
export function devSurfaceBlocks(address: string, env: Record<string, string | undefined> = process.env): boolean {
  if (!isDevSurface(env)) return false;
  // Dev surface: deny by default. Only the explicitly approved, controlled test identities in
  // MC_DEV_MAIL_ALLOW (exact addresses, comma-separated) may receive mail; missing → nobody.
  const allow = (env.MC_DEV_MAIL_ALLOW || '').split(',').map((x) => x.toLowerCase().trim()).filter(Boolean);
  return !allow.includes(address.toLowerCase().trim());
}

function isSynthetic(address: string): boolean {
  return address.toLowerCase().endsWith('.local');
}

/** Insert the audit row. Returns its id, or null if it could not be written —
 *  which is never treated as a failure of the send. */
async function writeLog(row: Record<string, unknown>): Promise<string | null> {
  try {
    const insert = (r: Record<string, unknown>) =>
      createServerClient().from('email_log').insert(r).select('id').single();
    let { data, error } = await insert(row);
    // Before migration 126 there is no candidate_id column: keep the row, lose the link.
    if (error && 'candidate_id' in row && isMissingColumn(error, 'candidate_id')) {
      const { candidate_id: _dropped, ...rest } = row;
      ({ data, error } = await insert(rest));
    }
    if (error) {
      // 42P01 = table missing, i.e. migration 096 has not been applied yet. Expected,
      // and not worth shouting about; anything else is a real problem worth a log line.
      if (error.code !== '42P01') console.error('email_log insert failed:', error.message);
      return null;
    }
    return (data?.id as string) ?? null;
  } catch (err) {
    console.error('email_log insert threw:', err);
    return null;
  }
}

/**
 * What `email_log.subject` stores (night queue #68). The code mail's subject holds the code ("הקוד שלך
 * הוא 123456"), and a live code in a staff-readable table is a sign-in for anyone who reads the row within its
 * lifetime. The subject that is SENT is unchanged; only the log copy is masked. Every other template is
 * logged as is — staff rely on the subject to recognise a mail.
 */
export function loggedSubject(template: string, subject: string): string {
  if (template !== 'login_code') return subject;
  return subject.replace(/\d{4,8}/g, '••••••');
}

export async function sendEmail(msg: OutboundEmail): Promise<SendResult> {
  const cfg = readEmailConfig();
  const from = senderWithName(cfg.from, msg.fromName);
  const asked = recipients(msg.to);
  const blockedOnDev = asked.filter((a) => devSurfaceBlocks(a));
  const to = asked.filter(a => !isSynthetic(a) && !blockedOnDev.includes(a));

  const base = {
    template: msg.template,
    recipients: msg.logNoAddress ? [] : to,
    subject: loggedSubject(msg.template, msg.subject),
    from_address: from,
    athlete_id: msg.athleteId ?? null,
    signup_request_id: msg.signupRequestId ?? null,
    ...(msg.candidateId ? { candidate_id: msg.candidateId } : {}),
  };

  if (!to.length && blockedOnDev.length) {
    const logId = await writeLog({ ...base, recipients: msg.logNoAddress ? [] : asked, status: 'skipped', error_code: 'dev-surface-guard' });
    return { ok: false, status: 'skipped', code: 'dev-surface-guard', reason: 'Not sent from the dev deployment to a staff inbox.', logId } as never;
  }
  if (!to.length && asked.length) {
    // Every address was synthetic: this person has no inbox, by design. Recorded as
    // SKIPPED, the same category as "no key in this environment" — not refused and
    // not failed, because there is nothing here to fix and nothing was lost. The
    // approval push is what reaches them.
    // Logs what was ASKED for, not the empty filtered list — "who was this meant
    // for" is the only useful thing about the row.
    const logId = await writeLog({ ...base, recipients: asked, status: 'skipped', error_code: 'synthetic-address' });
    return {
      ok: false,
      status: 'skipped',
      code: 'synthetic-address',
      reason: 'למשתמש הזה אין כתובת מייל אמיתית (התחברות דרך Strava) — נשלחה התראה במקום.',
      logId,
    };
  }

  if (!to.length) {
    // Nobody to write to. A bug in the caller, not an infrastructure failure, so it
    // is loud in the log and quiet to the user.
    console.error(`sendEmail(${msg.template}) called with no recipients`);
    return { ok: false, status: 'failed', code: 'no-recipients', reason: 'No recipient address', logId: null };
  }

  // Preview deployments legitimately have no key. Recorded rather than silently
  // dropped, so a missing mail in staging is still explainable afterwards.
  const transport = activeTransport();
  if (!cfg.hasKey && transport.name === 'resend') {
    const logId = await writeLog({ ...base, status: 'skipped', error_code: 'email-not-configured' });
    return {
      ok: false,
      status: 'skipped',
      code: 'email-not-configured',
      reason: 'שליחת מיילים לא מוגדרת בסביבה הזו (חסר RESEND_API_KEY).',
      logId,
    };
  }

  try {
    // The transport (lib/email/transport.ts) is the pluggable part; this file keeps
    // the rules: a result not an exception, never throw, log every attempt.
    const sent = await transport.send({ from, to, subject: msg.subject, html: msg.html, ...(msg.text ? { text: msg.text } : {}), replyTo: msg.replyTo, ...(msg.idempotencyKey ? { idempotencyKey: msg.idempotencyKey } : {}) });
    const error = sent.ok ? null : { name: sent.code, message: sent.reason };
    const data = sent.ok ? { id: sent.id ?? null } : null;

    // ⚠️ THE LINE THE WHOLE FILE IS ABOUT. A resolved promise is not a sent email.
    if (error) {
      const code = error.name || 'resend_error';
      const reason = error.message || 'Resend refused the send';
      const logId = await writeLog({ ...base, status: 'refused', error_code: code, error_message: reason });
      console.error(`Email refused (${msg.template}) → ${msg.logNoAddress ? 'unknown address' : to.join(', ')}: ${code}: ${reason}`);
      return { ok: false, status: 'refused', code, reason, logId };
    }

    const providerId = data?.id ?? null;
    // 'sent' means Resend accepted it — deliberately NOT 'delivered'. Only the webhook
    // may promote it, because the receiving server can still reject it after this.
    const logId = await writeLog({ ...base, status: 'sent', provider_id: providerId });
    return { ok: true, status: 'sent', providerId, logId };
  } catch (err) {
    // Network, timeout, a bad key shape — anything that never reached the API.
    const reason = err instanceof Error ? err.message : 'Send failed';
    const logId = await writeLog({ ...base, status: 'failed', error_code: 'exception', error_message: reason });
    console.error(`Email threw (${msg.template}) → ${msg.logNoAddress ? 'unknown address' : to.join(', ')}:`, err);
    return { ok: false, status: 'failed', code: 'exception', reason, logId };
  }
}
