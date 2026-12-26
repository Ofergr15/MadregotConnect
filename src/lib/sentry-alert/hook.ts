import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Sentry → owner push (Q-108). Sentry signs each webhook body with the integration's client
 * secret: `Sentry-Hook-Signature` = hex HMAC-SHA256 of the raw body. Pure helpers here; the
 * route (app/api/sentry/alert-hook) does the I/O.
 */
export const SENTRY_ALERT_KEY_PREFIX = 'sentry_alert:';
export const SENTRY_ALERT_WINDOW_MS = 10 * 60_000;

/** The secret is trimmed: pasted into the settings with a line end, it would refuse every alert. A blank one refuses all. */
export function verifySentrySignature(rawBody: string, signature: string | null, setting: string | undefined): boolean {
  const secret = setting?.trim();
  if (!secret || !signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(signature.toLowerCase(), 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : null);

/**
 * The issue a webhook is about: a stable key for the rate limit, and the short id (e.g.
 * MADREGOT-4F) for the text. Covers the issue resource (`data.issue`) and the alert-rule
 * action (`data.event`). Only these two fields are read — nothing else from the payload
 * (stack, message, user, tags) can reach the push. The short id is shape-checked so a
 * crafted value cannot carry text into it, and must start with a letter (MADREGOT-4F), so a
 * bare number is never mistaken for one.
 *
 * `shortId` is null when there is no usable short id. The numeric id is then kept only as the
 * rate-limit key and the tag; it is not shown, because a bare '#123456789' tells the owner
 * nothing (O-31).
 */
export function issueFromPayload(body: unknown): { key: string; shortId: string | null } | null {
  const data = obj(obj(body)?.data);
  if (!data) return null;
  const issue = obj(data.issue);
  const event = obj(data.event);
  const id = str(issue?.id) ?? str(event?.issue_id) ?? str(obj(event?.issue)?.id);
  const rawShort = str(issue?.shortId) ?? str(issue?.short_id) ?? str(obj(event?.issue)?.shortId) ?? str(event?.issue_short_id);
  const shortId = rawShort && /^[A-Z][A-Z0-9_-]{0,40}$/i.test(rawShort) ? rawShort.toUpperCase() : null;
  const safeId = id && /^[0-9A-Za-z_-]{1,40}$/.test(id) ? id : null;
  const key = safeId ?? shortId;
  if (!key) return null;
  return { key, shortId };
}

/** True when this issue was pushed less than SENTRY_ALERT_WINDOW_MS ago. */
export function withinWindow(lastIso: string | null | undefined, nowMs: number): boolean {
  if (!lastIso) return false;
  const t = Date.parse(lastIso);
  return Number.isFinite(t) && nowMs - t < SENTRY_ALERT_WINDOW_MS;
}

/** The push text. With no short id it says so in words instead of showing a bare number. */
export function alertBody(shortId: string | null, locale: string): { title: string; body: string } {
  const en = locale === 'en';
  if (!shortId) {
    return en
      ? { title: 'Madregot', body: 'Server error (no Sentry short id)' }
      : { title: 'מדרגות', body: 'תקלה בשרת (אין מזהה Sentry)' };
  }
  return en
    ? { title: 'Madregot', body: `Server error: ${shortId}` }
    : { title: 'מדרגות', body: `תקלה בשרת: ${shortId}` };
}
