import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Sentry → the owner, by push and mail (Q-108). Sentry signs each webhook body with the integration's client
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
 * (stack, message, user, tags) can reach the owner's text. The short id is shape-checked so a
 * crafted value cannot carry text into it.
 */
export function issueFromPayload(body: unknown): { key: string; shortId: string } | null {
  const data = obj(obj(body)?.data);
  if (!data) return null;
  const issue = obj(data.issue);
  const event = obj(data.event);
  const id = str(issue?.id) ?? str(event?.issue_id) ?? str(obj(event?.issue)?.id);
  const rawShort = str(issue?.shortId) ?? str(issue?.short_id) ?? str(obj(event?.issue)?.shortId) ?? str(event?.issue_short_id);
  const shortId = rawShort && /^[A-Z0-9][A-Z0-9_-]{0,40}$/i.test(rawShort) ? rawShort.toUpperCase() : null;
  const safeId = id && /^[0-9A-Za-z_-]{1,40}$/.test(id) ? id : null;
  const key = safeId ?? shortId;
  if (!key) return null;
  return { key, shortId: shortId ?? `#${safeId}` };
}

/** What is kept per issue: when it was last sent, and how urgent it was then ("<iso> P1"). */
export const stampOf = (iso: string, level: string | null): string => (level ? `${iso} ${level}` : iso);

/**
 * True when this issue was already sent less than SENTRY_ALERT_WINDOW_MS ago, at this urgency or a higher one.
 * One that became more urgent is sent again at once: a P1 a minute ago must not hold back the P0.
 */
export function withinWindow(stamp: string | null | undefined, nowMs: number, level: string | null = null): boolean {
  if (!stamp) return false;
  const [iso, was = 'P2'] = stamp.split(' ');
  const t = Date.parse(iso);
  return Number.isFinite(t) && nowMs - t < SENTRY_ALERT_WINDOW_MS && was <= (level ?? 'P2');
}
