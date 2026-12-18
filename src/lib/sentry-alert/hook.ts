import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Sentry → owner push (Q-108). Sentry signs each webhook body with the integration's client
 * secret: `Sentry-Hook-Signature` = hex HMAC-SHA256 of the raw body. Pure helpers here; the
 * route (app/api/sentry/alert-hook) does the I/O.
 */
export const SENTRY_ALERT_KEY_PREFIX = 'sentry_alert:';
export const SENTRY_ALERT_WINDOW_MS = 10 * 60_000;

export function verifySentrySignature(rawBody: string, signature: string | null, secret: string | undefined): boolean {
  if (!secret || !signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(signature.toLowerCase(), 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : null);

/** The only Sentry project whose issues reach the owner's phone. The iOS project does not. */
export const SENTRY_ALERT_PROJECT = 'madregot-web';

/**
 * The project slug. An issue-alert event carries only a numeric project, so there it is the
 * slug segment of the event's API url (/projects/<org>/<slug>/events/…).
 */
function projectSlug(issue: Obj | null, event: Obj | null): string | null {
  const direct = str(obj(issue?.project)?.slug) ?? str(obj(event?.project)?.slug) ?? str(obj(obj(event?.issue)?.project)?.slug);
  if (direct) return direct;
  return /\/projects\/[^/?#]+\/([^/?#]+)\/events\//.exec(str(event?.url) ?? '')?.[1] ?? null;
}

/** The issue's category, or its type when the payload has no category (an issue-alert event). */
function issueCategory(issue: Obj | null, event: Obj | null): string | null {
  const nested = obj(event?.issue);
  for (const o of [issue, nested]) {
    const category = str(o?.issueCategory) ?? str(o?.issue_category) ?? str(o?.category);
    if (category) return category;
  }
  return str(issue?.issueType) ?? str(issue?.type) ?? str(nested?.issueType) ?? str(event?.type);
}

/**
 * Whether the webhook is about an error in the web project. Everything else (performance / N+1,
 * the iOS project and its app hangs) is dropped, and so is a payload that doesn't say. Reads
 * the project slug and the category, nothing more.
 */
export function isWebError(body: unknown): boolean {
  const data = obj(obj(body)?.data);
  const issue = obj(data?.issue);
  const event = obj(data?.event);
  return projectSlug(issue, event) === SENTRY_ALERT_PROJECT && issueCategory(issue, event) === 'error';
}

/**
 * The issue a webhook is about: a stable key for the rate limit, and the short id (e.g.
 * MADREGOT-4F) for the text. Covers the issue resource (`data.issue`) and the alert-rule
 * action (`data.event`). Only these two fields are read — nothing else from the payload
 * (stack, message, user, tags) can reach the push. The short id is shape-checked so a
 * crafted value cannot carry text into it. Absent → null: the numeric id means nothing to
 * the reader, so it is never shown instead.
 */
export function issueFromPayload(body: unknown): { key: string; shortId: string | null } | null {
  const data = obj(obj(body)?.data);
  if (!data) return null;
  const issue = obj(data.issue);
  const event = obj(data.event);
  const nested = obj(event?.issue);
  const id = str(issue?.id) ?? str(event?.issue_id) ?? str(nested?.id);
  const rawShort = str(issue?.shortId) ?? str(issue?.short_id) ?? str(nested?.shortId) ?? str(nested?.short_id) ?? str(event?.issue_short_id);
  // <PROJECT>-<suffix> with a letter somewhere: a bare number is not a short id.
  const shortId = rawShort && /^(?=.*[A-Z])[A-Z0-9][A-Z0-9_-]{0,40}-[A-Z0-9]{1,10}$/i.test(rawShort) ? rawShort.toUpperCase() : null;
  const safeId = id && /^[0-9A-Za-z_-]{1,40}$/.test(id) ? id : null;
  const key = safeId ?? shortId;
  return key ? { key, shortId } : null;
}

/** True when this issue was pushed less than SENTRY_ALERT_WINDOW_MS ago. */
export function withinWindow(lastIso: string | null | undefined, nowMs: number): boolean {
  if (!lastIso) return false;
  const t = Date.parse(lastIso);
  return Number.isFinite(t) && nowMs - t < SENTRY_ALERT_WINDOW_MS;
}

export function alertBody(shortId: string | null, locale: string): { title: string; body: string } {
  const suffix = shortId ? `: ${shortId}` : '';
  return locale === 'en'
    ? { title: 'Madregot', body: `Server error${suffix}` }
    : { title: 'מדרגות', body: `תקלה בשרת${suffix}` };
}
