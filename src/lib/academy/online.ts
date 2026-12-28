/**
 * The online academy (set 13.12, native `r-academy-online`, flag `native_academy_online`, default off).
 *
 * Members who don't run with the club get the academy without the run-compliance parts: the pro
 * content, the events, a Zoom per season, and personal goals their coach sets and they tick.
 * Contract: docs/native-contracts/academy-online.md (the header of AcademyOnlineModel.swift).
 *
 * Defaults (owner, 13.12):
 *  - the online track has the SAME coaches as the academy — the trainee's `academy_trainee_coaches`;
 *  - ONE Zoom link per season, every `zoomEveryDays` (14) from `zoomFirstDate` — app_settings
 *    `academy_online_season`, a single JSON row edited by staff only.
 *
 * Storage: migration 411 (`academy_online_goals`, `athletes.academy_track`). Pure helpers here; the
 * reads/writes are in online-server.ts.
 */

export const ACADEMY_ONLINE_FEATURE = 'native_academy_online' as const;
/** Item 165: the manager chooses a trainee's track (PUT online/track, `academyTrack` on the members list). Its own
 *  switch, on by default, so the choice can be made while the online home is still closed. The route also opens with
 *  native_academy_online, whose pane moves a trainee too. */
export const ACADEMY_TRACK_CHOICE_FEATURE = 'academy_track_choice' as const;
/** The app's mark of a trainee's track in the lists. On for a coach = the members list says the track of their own trainees. */
export const ACADEMY_TRACK_MARKS_FEATURE = 'native_academy_track_marks' as const;
export const ACADEMY_ONLINE_GOALS_TABLE = 'academy_online_goals';
export const ACADEMY_ONLINE_SEASON_KEY = 'academy_online_season';
export const GOAL_TITLE_MAX = 120;
/** A trainee's list stays a short list; the 51st goal is refused. */
export const GOALS_PER_ATHLETE_MAX = 50;
export const CONTENT_LIMIT = 20;
export const EVENTS_LIMIT = 10;

export type AcademyTrack = 'frontal' | 'online';

/** 'frontal' is the academy inside the packs, on the screens "אקדמיה בדבוקות" (owner, 25.12); never the club's own packs.
 *  NULL / anything unknown = frontal: every academy member before 411 is frontal. */
export function trackOf(v: unknown): AcademyTrack {
  return v === 'online' ? 'online' : 'frontal';
}

/** What somebody chose: null = nobody has yet. Where people are listed for choosing, that is not "frontal". */
export function chosenTrack(v: unknown): AcademyTrack | null {
  return v === 'online' || v === 'frontal' ? v : null;
}

/** What the person asked for in the academy form (`academy_intake.focus`): training with meetings, or online alone.
 *  Anything else is not an answer. The one reading of that question. */
export function trackFromForm(focus: unknown): AcademyTrack | null {
  const f = typeof focus === 'string' ? focus.trim() : '';
  if (f.startsWith('רק')) return 'online';
  return f.includes('מפגשים') ? 'frontal' : null;
}

/**
 * Is this an online trainee, whom the question after a run and the staff's summary leave out? Owner, 25.12: item 159
 * "everyone except online", and item 165 (the field where staff set the track) feeds it. No track set = the academy in the
 * packs = asked and counted. The one place for the rule: lib/feedback/quality-hour.ts, lib/quality-session/team-summary.ts.
 */
export function isOnlineTrainee(a: { is_academy?: boolean | null; academy_track?: string | null } | null | undefined): boolean {
  return !!a?.is_academy && trackOf(a.academy_track) === 'online';
}

export interface GoalRow {
  id: string;
  athlete_id: string;
  set_by?: string | null;
  text: string;
  done: boolean | null;
  done_at: string | null;
  created_at?: string | null;
}

export interface OnlineGoal { id: string; title: string; done: boolean; doneAt: string | null }

export function goalOut(r: GoalRow): OnlineGoal {
  return { id: String(r.id), title: String(r.text ?? ''), done: !!r.done, doneAt: r.done_at ? String(r.done_at) : null };
}

/** A goal's title: trimmed, 1…120 characters (AORules.validTitle). */
export function validGoalTitle(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  const len = Array.from(t).length;
  return len >= 1 && len <= GOAL_TITLE_MAX ? t : null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Only an https link with a host leaves the server (a Zoom link is a link out of the app). */
export function httpsLink(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v.trim());
    return u.protocol === 'https:' && !!u.hostname ? u.toString() : null;
  } catch {
    return null;
  }
}

export interface OnlineSeason {
  name: string | null;
  zoomLink: string | null;
  zoomFirstDate: string | null;
  zoomTime: string | null;
  zoomEveryDays: number;
  zoomNextDate: string | null;
}

/** The next session on or after `today`, every `every` days from `first`. Mirrors AORules.nextZoom. */
export function nextZoomDate(first: string | null, every: number, today: string): string | null {
  if (!first || !YMD.test(first) || !YMD.test(today)) return null;
  if (first >= today) return first;
  const f = Date.parse(`${first}T00:00:00Z`);
  const t = Date.parse(`${today}T00:00:00Z`);
  const days = Math.round((t - f) / 86_400_000);
  const steps = Math.ceil(days / every);
  return new Date(f + steps * every * 86_400_000).toISOString().slice(0, 10);
}

/**
 * The season row from app_settings (`value` is JSON text). Bad fields drop to null rather than failing
 * the screen; no row / unreadable JSON = no season. `zoomNextDate` is computed here so the app and the
 * server agree on one date.
 */
export function parseSeason(value: unknown, today: string): OnlineSeason | null {
  let j: unknown = value;
  if (typeof value === 'string') {
    try { j = JSON.parse(value); } catch { return null; }
  }
  if (!j || typeof j !== 'object') return null;
  const s = j as Record<string, unknown>;
  const str = (v: unknown, max = 120) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
  const first = typeof s.zoomFirstDate === 'string' && YMD.test(s.zoomFirstDate) ? s.zoomFirstDate : null;
  const time = typeof s.zoomTime === 'string' && HHMM.test(s.zoomTime) ? s.zoomTime : null;
  const everyRaw = Number(s.zoomEveryDays);
  const every = Number.isInteger(everyRaw) && everyRaw >= 1 && everyRaw <= 90 ? everyRaw : 14;
  const zoomLink = httpsLink(s.zoomLink);
  return {
    name: str(s.name),
    zoomLink,
    zoomFirstDate: first,
    zoomTime: time,
    zoomEveryDays: every,
    zoomNextDate: zoomLink ? nextZoomDate(first, every, today) : null,
  };
}

export interface ContentRow {
  id: string;
  kind: string;
  title: string;
  body?: string | null;
  date?: string | null;
  start_time?: string | null;
  link?: string | null;
  audience?: string;
  /** The calendar row of a club-wide event / zoom. Deleting the event empties it (407, ON DELETE SET NULL). */
  event_id?: string | null;
  created_at?: string | null;
}

export interface OnlineContent { id: string; title: string; body: string | null; link: string | null; date: string | null }
export interface OnlineEvent { id: string; title: string; date: string; startTime: string | null; location: string | null }

/**
 * A club-wide event / zoom is on the club's calendar too, and its `event_id` empties when that event is deleted: then it is
 * gone here as well. The academy's own ones never had a calendar row, so an empty `event_id` says nothing about them.
 */
const eventGone = (r: ContentRow) => r.kind !== 'content' && r.audience === 'club' && r.event_id === null;

/**
 * content_items (407) → the two lists. `content` = kind 'content', newest first; `events` = 'event' / 'zoom'
 * dated today or later, soonest first. Only the club- and academy-wide audiences reach here (the read asks
 * for no other); a pack-only item belongs to a pack the online member doesn't run with.
 */
export function splitContent(rows: ContentRow[], today: string): { content: OnlineContent[]; events: OnlineEvent[] } {
  const content = rows
    .filter((r) => r.kind === 'content' && (r.audience === 'academy' || r.audience === 'club'))
    .sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')))
    .slice(0, CONTENT_LIMIT)
    .map((r) => ({
      id: String(r.id), title: String(r.title), body: r.body ?? null, link: httpsLink(r.link),
      date: r.date ? String(r.date).slice(0, 10) : (r.created_at ? String(r.created_at).slice(0, 10) : null),
    }));
  const events = rows
    .filter((r) => (r.kind === 'event' || r.kind === 'zoom') && (r.audience === 'academy' || r.audience === 'club')
      && !eventGone(r) && !!r.date && String(r.date).slice(0, 10) >= today)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.start_time ?? '').localeCompare(String(b.start_time ?? '')))
    .slice(0, EVENTS_LIMIT)
    .map((r) => ({
      id: String(r.id), title: String(r.title), date: String(r.date).slice(0, 10),
      startTime: r.start_time ? String(r.start_time).slice(0, 5) : null,
      // content_items has no place column; a Zoom says so.
      location: r.kind === 'zoom' ? 'זום' : null,
    }));
  return { content, events };
}

/** A real calendar date in YYYY-MM-DD (2026-02-31 is not). */
function realYmd(v: string): boolean {
  if (!YMD.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export interface SeasonInput { name: string | null; zoomLink: string | null; zoomFirstDate: string | null; zoomTime: string | null; zoomEveryDays: number }

/**
 * The staff PUT body for the season row. Strict where parseSeason is lenient: a present-but-bad field is a
 * 400 naming it (parseSeason would quietly drop it and the coach would never know). `zoomLink` is required —
 * https, or `null` to take the link down; a link needs `zoomFirstDate` so the app can compute the next date.
 */
export function validSeasonInput(body: unknown): { ok: true; value: SeasonInput } | { ok: false; fields: string[] } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, fields: ['body'] };
  const b = body as Record<string, unknown>;
  const fields: string[] = [];
  const absent = (v: unknown) => v === undefined || v === null || v === '';

  let name: string | null = null;
  if (!absent(b.name)) {
    if (typeof b.name !== 'string' || !b.name.trim() || Array.from(b.name.trim()).length > 120) fields.push('name');
    else name = b.name.trim();
  }
  let zoomLink: string | null = null;
  if (b.zoomLink === null) zoomLink = null;
  else if (!(zoomLink = httpsLink(b.zoomLink))) fields.push('zoomLink');
  let zoomFirstDate: string | null = null;
  if (!absent(b.zoomFirstDate)) {
    if (typeof b.zoomFirstDate !== 'string' || !realYmd(b.zoomFirstDate)) fields.push('zoomFirstDate');
    else zoomFirstDate = b.zoomFirstDate;
  } else if (zoomLink) fields.push('zoomFirstDate');
  let zoomTime: string | null = null;
  if (!absent(b.zoomTime)) {
    if (typeof b.zoomTime !== 'string' || !HHMM.test(b.zoomTime)) fields.push('zoomTime');
    else zoomTime = b.zoomTime;
  }
  let zoomEveryDays = 14;
  if (!absent(b.zoomEveryDays)) {
    const n = b.zoomEveryDays;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 90) fields.push('zoomEveryDays');
    else zoomEveryDays = n;
  }
  if (fields.length) return { ok: false, fields: [...new Set(fields)] };
  return { ok: true, value: { name, zoomLink, zoomFirstDate, zoomTime, zoomEveryDays } };
}
