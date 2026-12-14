import type { NotificationLocale } from '@/lib/notifications/locale';

/**
 * Workout sharing (d0112) — the pure half: what a share is, what a request may say, what a response may
 * show. The DB half is ./server.ts; the routes are app/api/workout-shares/**.
 *
 * A share is a REFERENCE to a workout — a plan day (week start + day 0–6) or one of the sender's own
 * activities — plus an optional message, to one member or to the sender's pack. It never carries a
 * track: `shapeShare` builds every response from an explicit field list, and the contract test asserts no
 * key anywhere in a response looks like GPS (polyline / stream / latlng / route / map / position).
 */

export const SHARE_STATUSES = ['sent', 'seen', 'joined', 'declined'] as const;
export type ShareStatus = (typeof SHARE_STATUSES)[number];
export const RESPONSE_ACTIONS = ['seen', 'join', 'decline'] as const;
export type ResponseAction = (typeof RESPONSE_ACTIONS)[number];

export const MESSAGE_MAX = 280;
/** Rate limits per sender (shares) and per responder (answers). */
export const SHARE_LIMIT_PER_HOUR = 20;
export const SHARE_LIMIT_PER_DAY = 50;
export const RESPOND_LIMIT_PER_HOUR = 120;
export const LIST_DEFAULT = 30;
export const LIST_MAX = 50;

/** Stable error codes (the native client switches on these, never on the text). */
export const SHARE_ERRORS = {
  feature_off: 404,
  not_member: 403,
  invalid_body: 400,
  invalid_target: 400,
  invalid_workout: 400,
  self_share: 400,
  not_found: 404,
  rate_limited: 429,
  not_ready: 503,
  internal: 500,
} as const;
export type ShareErrorCode = keyof typeof SHARE_ERRORS;

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export type ShareTarget = { kind: 'athlete'; id: string } | { kind: 'group'; id: string };
export type ShareWorkout = { kind: 'plan_day'; weekStart: string; day: number } | { kind: 'activity'; id: string };

export interface ShareRequest {
  target: ShareTarget;
  workout: ShareWorkout;
  message: string | null;
}

/** A calendar date that exists ("2026-02-30" is not one). */
function isRealDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** Trim, drop control characters, cap. Empty → null. */
export function cleanMessage(v: unknown): string | null | 'too_long' {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') return 'too_long';
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (!s) return null;
  if ([...s].length > MESSAGE_MAX) return 'too_long';
  return s;
}

/**
 * Read a POST body. Exactly one target (toAthleteId | groupId) and exactly one workout
 * (planDay {weekStart, day} | activityId). Identity is never read from the body — a `fromAthleteId` or
 * `athleteId` field is ignored, the sender is the JWT's caller.
 */
export function parseShareRequest(body: unknown): { ok: true; value: ShareRequest } | { ok: false; code: ShareErrorCode } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, code: 'invalid_body' };
  const b = body as Record<string, unknown>;
  const to = b.toAthleteId, group = b.groupId;
  if ((to === undefined) === (group === undefined)) return { ok: false, code: 'invalid_target' };
  const targetId = (to ?? group) as unknown;
  if (typeof targetId !== 'string' || !UUID_RE.test(targetId)) return { ok: false, code: 'invalid_target' };
  const target: ShareTarget = to !== undefined ? { kind: 'athlete', id: targetId } : { kind: 'group', id: targetId };

  const plan = b.planDay, act = b.activityId;
  if ((plan === undefined) === (act === undefined)) return { ok: false, code: 'invalid_workout' };
  let workout: ShareWorkout;
  if (plan !== undefined) {
    const p = plan as Record<string, unknown> | null;
    if (!p || typeof p !== 'object' || typeof p.weekStart !== 'string' || !isRealDate(p.weekStart)
      || typeof p.day !== 'number' || !Number.isInteger(p.day) || p.day < 0 || p.day > 6) {
      return { ok: false, code: 'invalid_workout' };
    }
    workout = { kind: 'plan_day', weekStart: p.weekStart, day: p.day };
  } else {
    if (typeof act !== 'string' || !UUID_RE.test(act)) return { ok: false, code: 'invalid_workout' };
    workout = { kind: 'activity', id: act };
  }

  const message = cleanMessage(b.message);
  if (message === 'too_long') return { ok: false, code: 'invalid_body' };
  return { ok: true, value: { target, workout, message } };
}

export function parseRespond(body: unknown): ResponseAction | null {
  const a = body && typeof body === 'object' ? (body as Record<string, unknown>).action : undefined;
  return typeof a === 'string' && (RESPONSE_ACTIONS as readonly string[]).includes(a) ? (a as ResponseAction) : null;
}

export const ACTION_STATUS: Record<ResponseAction, Exclude<ShareStatus, 'sent'>> = { seen: 'seen', join: 'joined', decline: 'declined' };

/**
 * The status after an answer. `seen` never overwrites an answer (opening the share again doesn't undo a
 * "join"); join ↔ decline may change (people change their mind). Pure.
 */
export function nextStatus(current: ShareStatus | null | undefined, action: ResponseAction): ShareStatus {
  const target = ACTION_STATUS[action];
  if (target === 'seen' && (current === 'joined' || current === 'declined')) return current;
  return target;
}

/** Does this answer notify the sender? Only a real answer (join / decline) that changed something. */
export function notifiesSender(before: ShareStatus | null | undefined, after: ShareStatus): boolean {
  return (after === 'joined' || after === 'declined') && before !== after;
}

/** Rate rule over the sender's recent share timestamps (ISO). Pure. */
export function shareRateLimited(recentCreatedAt: string[], nowMs: number): boolean {
  const hour = recentCreatedAt.filter((t) => nowMs - Date.parse(t) < 60 * 60 * 1000).length;
  const day = recentCreatedAt.filter((t) => nowMs - Date.parse(t) < 24 * 60 * 60 * 1000).length;
  return hour >= SHARE_LIMIT_PER_HOUR || day >= SHARE_LIMIT_PER_DAY;
}

export function respondRateLimited(recentUpdatedAt: string[], nowMs: number): boolean {
  return recentUpdatedAt.filter((t) => nowMs - Date.parse(t) < 60 * 60 * 1000).length >= RESPOND_LIMIT_PER_HOUR;
}

export function parseLimit(v: string | null): number {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? Math.min(n, LIST_MAX) : LIST_DEFAULT;
}

export function parseBefore(v: string | null): string | null {
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

// ── response shape ─────────────────────────────────────────────────────────────────────────────────────────

export interface ShareRow {
  id: string;
  from_athlete: string;
  to_athlete: string | null;
  group_id: string | null;
  plan_week_start: string | null;
  plan_day: number | null;
  activity_id: string | null;
  message: string | null;
  status: string;
  created_at: string;
}

export interface PersonRef { id: string; name: string | null; avatarUrl: string | null }

export interface ShareOut {
  id: string;
  from: PersonRef;
  toAthleteId: string | null;
  groupId: string | null;
  planDay: { weekStart: string; day: number } | null;
  activityId: string | null;
  message: string | null;
  status: ShareStatus;
  /** The reader's own answer (incoming), null when they haven't answered or it's theirs. */
  myStatus: ShareStatus | null;
  /** Outgoing only: how many answered each way. */
  counts: { seen: number; joined: number; declined: number } | null;
  createdAt: string;
  /**
   * 13.12 (r-workout-share): what the card says about the workout — `{ title, sub }`, or null when it can't
   * be named (no plan that week, the activity gone). A name and a distance only: never a pace, a time of day
   * or anything from the track, so a share shows nothing the sender's feed card doesn't already show.
   */
  workout: WorkoutSummary | null;
}

export interface WorkoutSummary { title: string; sub: string | null }

const TITLE_MAX = 80;

/** "9.5 ק״מ" (one decimal, trailing .0 dropped); null for no distance. */
export function kmLabel(meters: number | null | undefined): string | null {
  if (typeof meters !== 'number' || !Number.isFinite(meters) || meters <= 0) return null;
  const km = Math.round(meters / 100) / 10;
  return `${Number.isInteger(km) ? km.toFixed(0) : km.toFixed(1)} ק״מ`;
}

/** A plan day's card: the workout's own name, and its planned distance. Pure. */
export function planDaySummary(w: { workoutName?: unknown; name?: unknown } | null | undefined, meters: number | null): WorkoutSummary | null {
  if (!w) return null;
  const title = String(w.workoutName || w.name || '').trim().slice(0, TITLE_MAX);
  if (!title) return null;
  return { title, sub: kmLabel(meters) };
}

/** A shared run's card: its name (else "ריצה") and its distance. No pace — the sender may hide it. Pure. */
export function activitySummary(a: { name?: unknown; distance?: unknown } | null | undefined): WorkoutSummary | null {
  if (!a) return null;
  const title = String(a.name || '').trim().slice(0, TITLE_MAX) || 'ריצה';
  return { title, sub: kmLabel(typeof a.distance === 'number' ? a.distance : Number(a.distance)) };
}

const asStatus = (v: unknown): ShareStatus => ((SHARE_STATUSES as readonly string[]).includes(v as string) ? (v as ShareStatus) : 'sent');

/** Every response is built here, field by field — nothing from the row passes through unnamed. */
export function shapeShare(
  row: ShareRow,
  people: ReadonlyMap<string, { name: string | null; avatar_url: string | null }>,
  extra: { myStatus?: ShareStatus | null; counts?: ShareOut['counts']; workout?: WorkoutSummary | null } = {},
): ShareOut {
  const p = people.get(row.from_athlete);
  return {
    id: row.id,
    from: { id: row.from_athlete, name: p?.name ?? null, avatarUrl: p?.avatar_url ?? null },
    toAthleteId: row.to_athlete ?? null,
    groupId: row.group_id ?? null,
    planDay: row.plan_week_start != null && row.plan_day != null ? { weekStart: String(row.plan_week_start).slice(0, 10), day: Number(row.plan_day) } : null,
    activityId: row.activity_id ?? null,
    message: row.message ?? null,
    status: asStatus(row.status),
    myStatus: extra.myStatus ?? null,
    counts: extra.counts ?? null,
    createdAt: row.created_at,
    workout: extra.workout ?? null,
  };
}

/** Keys that would mean a track leaked into a response. The contract test walks every response for them. */
export const GPS_KEY_RE = /polyline|stream|latlng|lat_lng|coordinates|route|map|gps|position|track/i;

export function gpsKeys(v: unknown, path = ''): string[] {
  if (Array.isArray(v)) return v.flatMap((x, i) => gpsKeys(x, `${path}[${i}]`));
  if (v && typeof v === 'object') {
    return Object.entries(v as Record<string, unknown>).flatMap(([k, x]) => [
      ...(GPS_KEY_RE.test(k) ? [`${path}.${k}`] : []),
      ...gpsKeys(x, `${path}.${k}`),
    ]);
  }
  return [];
}

// ── notification copy ──────────────────────────────────────────────────────────────────────────────────────

const first = (name: string | null | undefined) => (name || '').trim().split(/\s+/)[0] || '';

export function shareCopy(locale: NotificationLocale, from: string | null, message: string | null): { title: string; body: string } {
  const who = first(from);
  if (locale === 'en') {
    return { title: who ? `${who} shared a workout with you` : 'A workout was shared with you', body: message || 'Open it to see the workout and answer.' };
  }
  return { title: who ? `${who} שיתפו איתך אימון` : 'שיתפו איתך אימון', body: message || 'פתחו כדי לראות את האימון ולענות.' };
}

export function responseCopy(locale: NotificationLocale, who: string | null, status: 'joined' | 'declined'): { title: string; body: string } {
  const n = first(who);
  if (locale === 'en') {
    return status === 'joined'
      ? { title: `${n || 'A teammate'} is joining your workout`, body: 'They answered your share.' }
      : { title: `${n || 'A teammate'} can't make it this time`, body: 'They answered your share.' };
  }
  // Neutral Hebrew: plural verbs, no gendered noun for the person (the name, or "תשובה לשיתוף").
  return status === 'joined'
    ? { title: n ? `${n} — מצטרפים לאימון ששיתפת` : 'תשובה לשיתוף: מצטרפים לאימון', body: 'התקבלה תשובה לשיתוף.' }
    : { title: n ? `${n} — לא מגיעים הפעם` : 'תשובה לשיתוף: לא הפעם', body: 'התקבלה תשובה לשיתוף.' };
}

/** Where a share notification opens (no screen yet; native maps it to the inbox until the UI round). */
export const shareUrl = (id: string) => `/dashboard/shares?share=${id}`;
