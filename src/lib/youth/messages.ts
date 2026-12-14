/**
 * U21 youth ↔ staff message threads (set 13.12 C10, migration 415, flag `youth_u21`). Pure parts:
 * validation, the rate limit decision and the wire shape. The gate and the reads are in
 * ./messages-server.ts; the route is /api/youth/messages. Contract: docs/native-contracts/youth-messages.md.
 *
 * A thread is ONE youth athlete and the club's staff. Nothing else exists: no youth↔youth, no
 * youth↔adult-runner, no group. Text only. Append-only (no edit, no delete).
 */

export const YOUTH_MESSAGES_TABLE = 'youth_messages';
export const YOUTH_MESSAGES_FEATURE = 'youth_u21' as const;
/** The permission key (role_mobile_tab_permissions) a youth's role needs. Migration 415 seeds it for `u21`. */
export const YOUTH_MESSAGES_TAB = 'messages';

/** Matches the table's CHECK. */
export const YOUTH_TEXT_MAX = 1000;
/** Page size of a thread read. */
export const YOUTH_PAGE = 100;
/** Youth sends: at most this many per minute and per hour (staff are not limited). */
export const YOUTH_PER_MINUTE = 5;
export const YOUTH_PER_HOUR = 30;

export const YOUTH_MESSAGE_COLS = 'id, athlete_id, sender_id, sender_seat, body, created_at';

export type Seat = 'youth' | 'staff';

export interface YouthMessageRow {
  id: string;
  athlete_id: string;
  sender_id: string;
  sender_seat: Seat | string;
  body: string;
  created_at: string;
}

export interface YouthMessage {
  id: string;
  athleteId: string;
  text: string;
  at: string;
  from: Seat;
  senderId: string;
  /** First name of the sender (a coach for the youth; the youth for staff). Null when unknown. */
  senderName: string | null;
}

export function firstName(name: string | null | undefined): string | null {
  const f = String(name ?? '').trim().split(/\s+/)[0];
  return f ? f : null;
}

export function toYouthMessage(r: YouthMessageRow, names: Map<string, string | null>): YouthMessage {
  return {
    id: r.id,
    athleteId: r.athlete_id,
    text: r.body,
    at: r.created_at,
    from: r.sender_seat === 'youth' ? 'youth' : 'staff',
    senderId: r.sender_id,
    senderName: firstName(names.get(r.sender_id)),
  };
}

/** The only keys a POST body may carry. Anything else (an attachment, a location, an image) is refused. */
const ALLOWED_KEYS = new Set(['text', 'athleteId']);

export type SendBody =
  | { ok: true; text: string; athleteId: string | null }
  | { ok: false; code: 'bad_request' | 'text_only' | 'empty' | 'too_long'; error: string };

/** Validate a POST body. Text is trimmed; 1..YOUTH_TEXT_MAX characters after the trim. */
export function parseSendBody(body: unknown): SendBody {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, code: 'bad_request', error: 'JSON object required' };
  const b = body as Record<string, unknown>;
  const extra = Object.keys(b).filter((k) => !ALLOWED_KEYS.has(k));
  if (extra.length) return { ok: false, code: 'text_only', error: `Text only; not allowed: ${extra.join(', ')}` };
  if (typeof b.text !== 'string') return { ok: false, code: 'bad_request', error: 'text must be a string' };
  if (b.athleteId != null && (typeof b.athleteId !== 'string' || !b.athleteId.trim())) return { ok: false, code: 'bad_request', error: 'athleteId must be a string' };
  const text = b.text.trim();
  if (!text) return { ok: false, code: 'empty', error: 'text required' };
  // Code points, not UTF-16 units: the DB CHECK counts characters.
  if ([...text].length > YOUTH_TEXT_MAX) return { ok: false, code: 'too_long', error: `text longer than ${YOUTH_TEXT_MAX}` };
  return { ok: true, text, athleteId: typeof b.athleteId === 'string' ? b.athleteId.trim() : null };
}

/**
 * The youth send limit, from the sender's own recent send times (ISO strings, any order).
 * Null = may send; else the seconds until the oldest send in the full window ages out.
 */
export function rateLimitRetryAfter(recent: string[], now: number): number | null {
  const times = recent.map((t) => Date.parse(t)).filter((t) => Number.isFinite(t)).sort((a, b) => b - a);
  const minute = times.filter((t) => now - t < 60_000);
  if (minute.length >= YOUTH_PER_MINUTE) return Math.max(1, Math.ceil((minute[YOUTH_PER_MINUTE - 1] + 60_000 - now) / 1000));
  const hour = times.filter((t) => now - t < 3_600_000);
  if (hour.length >= YOUTH_PER_HOUR) return Math.max(1, Math.ceil((hour[YOUTH_PER_HOUR - 1] + 3_600_000 - now) / 1000));
  return null;
}
