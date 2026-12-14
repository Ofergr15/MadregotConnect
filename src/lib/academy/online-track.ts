/**
 * The online academy TRACK (owner item 14, flag `academy_online_track`, default off), on top of the online
 * academy of 411 (`native_academy_online`). Pure rules; the I/O is in online-server.ts and the routes.
 * Contract: docs/native-contracts/academy-online-track.md. Storage: migration 420.
 *
 *  - The track comes from the questionnaire. The academy form's `focus` answer ("רק תכנית אימון און ליין
 *    ומעקב" → online, "שילוב … עם מפגשים פיזיים" → frontal), or the club sign-up's `canAttend` (item 13:
 *    false → online). Staff override it with PUT /api/academy/online/track, and a later questionnaire never
 *    undoes a staff choice (`academy_track_source`).
 *  - A cohort has its own Zoom link and a biweekly meeting: a first date, every `everyDays` (14) days, at an
 *    HH:MM in Asia/Jerusalem. The next meetings are computed here, as real instants, so a meeting at 20:30
 *    stays at 20:30 Israel time across the clock changes. Only a trainee ON THE ONLINE TRACK (and staff)
 *    ever gets a link.
 *  - Goals: the trainee and their coaches / the academy manager create, edit and delete. Nobody else.
 */
import { israelWallToUtc } from '@/lib/notifications/scheduling';
import { httpsLink, type AcademyTrack } from './online';

export const ACADEMY_ONLINE_TRACK_FEATURE = 'academy_online_track' as const;
export const ACADEMY_ONLINE_COHORTS_TABLE = 'academy_online_cohorts';
export const COHORT_NAME_MAX = 120;
/** How long after its start a meeting still counts as "now" (it is still on): 90 minutes. */
export const MEETING_GRACE_MIN = 90;
/** How many upcoming meetings /me answers. */
export const MEETINGS_AHEAD = 4;
export const MEETING_TZ = 'Asia/Jerusalem';

export type TrackSource = 'questionnaire' | 'staff' | 'default';

/** The academy form's two `focus` answers (src/app/academy-register/page.tsx). */
export const FOCUS_ONLINE = 'רק תכנית אימון און ליין ומעקב';
export const FOCUS_FRONTAL = 'שילוב של תכנית און ליין עם מפגשים פיזיים';

/**
 * The questionnaire's answer as a track, or null when it says nothing. The academy form's `focus` wins (it
 * is the academy's own question); else the club sign-up's `canAttend` (item 13: can't come → online).
 */
export function trackFromIntake(intake: unknown): AcademyTrack | null {
  if (!intake || typeof intake !== 'object' || Array.isArray(intake)) return null;
  const r = intake as Record<string, unknown>;
  const focus = typeof r.focus === 'string' ? r.focus.trim() : '';
  if (focus === FOCUS_ONLINE) return 'online';
  if (focus === FOCUS_FRONTAL) return 'frontal';
  if (r.canAttend === false) return 'online';
  if (r.canAttend === true) return 'frontal';
  return null;
}

export interface TrackRow {
  academy_track?: string | null;
  academy_track_source?: string | null;
  academy_intake?: unknown;
}

/**
 * The trainee's track and where it came from. A stored track wins; a stored track with no source (set before
 * 420, by the manager) is staff. No stored track → the questionnaire, else frontal.
 */
export function effectiveTrack(row: TrackRow): { track: AcademyTrack; source: TrackSource } {
  const t = row.academy_track;
  if (t === 'online' || t === 'frontal') {
    return { track: t, source: row.academy_track_source === 'questionnaire' ? 'questionnaire' : 'staff' };
  }
  const fromForm = trackFromIntake(row.academy_intake);
  return fromForm ? { track: fromForm, source: 'questionnaire' } : { track: 'frontal', source: 'default' };
}

/** May a (new) questionnaire answer write the track: only over nothing or over an earlier questionnaire. */
export function questionnaireMaySet(row: TrackRow): boolean {
  if (row.academy_track == null) return true;
  return row.academy_track_source === 'questionnaire';
}

// ── meetings ────────────────────────────────────────────────────────────────────────────────────────────

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY_MS = 86_400_000;

export interface Meeting {
  /** Israel calendar date, YYYY-MM-DD. */
  date: string;
  /** Israel wall time, HH:MM, or null when the cohort has no time (then `startsAt` is null too). */
  time: string | null;
  /** The real instant (UTC ISO). Null without a time. */
  startsAt: string | null;
}

export interface MeetingRule { firstDate: string | null; time: string | null; everyDays: number }

function realYmd(v: string): boolean {
  if (!YMD.test(v)) return false;
  return new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
}

function israelYmd(ms: number): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: MEETING_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

/** The meeting on the Israel date `ymd` (a calendar day, not 24 hours: the clock change can't shift it). */
function meetingOn(ymd: string, time: string | null): Meeting {
  if (!time) return { date: ymd, time: null, startsAt: null };
  const [, y, m, d] = YMD.exec(ymd)!;
  const [, hh, mm] = HHMM.exec(time)!;
  return { date: ymd, time, startsAt: new Date(israelWallToUtc(+y, +m, +d, +hh, +mm)).toISOString() };
}

/**
 * The next `count` meetings at or after `nowMs`, every `everyDays` CALENDAR days from `firstDate`, each at
 * `time` Israel time. A meeting that started less than MEETING_GRACE_MIN ago is still listed (it is on now);
 * without a time, today's date counts all day. Bad input → [].
 */
export function nextMeetings(rule: MeetingRule, nowMs: number, count = MEETINGS_AHEAD): Meeting[] {
  const { firstDate, everyDays } = rule;
  const time = rule.time && HHMM.test(rule.time) ? rule.time : null;
  if (!firstDate || !realYmd(firstDate) || !Number.isInteger(everyDays) || everyDays < 1 || count < 1) return [];
  const first = Date.parse(`${firstDate}T00:00:00Z`);
  const today = Date.parse(`${israelYmd(nowMs)}T00:00:00Z`);
  // The step whose date is on/after yesterday (Israel): a late meeting yesterday can still be within grace.
  let k = Math.max(0, Math.ceil((today - DAY_MS - first) / (everyDays * DAY_MS)));
  const out: Meeting[] = [];
  const graceMs = MEETING_GRACE_MIN * 60_000;
  const todayYmd = israelYmd(nowMs);
  for (let guard = 0; out.length < count && guard < count + 4; guard++, k++) {
    const ymd = new Date(first + k * everyDays * DAY_MS).toISOString().slice(0, 10);
    const m = meetingOn(ymd, time);
    const live = m.startsAt ? Date.parse(m.startsAt) + graceMs > nowMs : ymd >= todayYmd;
    if (live) out.push(m);
  }
  return out;
}

// ── cohorts ─────────────────────────────────────────────────────────────────────────────────────────────

export interface CohortRow {
  id: string;
  name: string;
  zoom_link: string | null;
  first_date: string | null;
  meet_time: string | null;
  every_days: number | null;
  archived_at?: string | null;
  created_at?: string | null;
}

export interface Cohort {
  id: string;
  name: string;
  zoomLink: string | null;
  firstDate: string | null;
  time: string | null;
  everyDays: number;
  timezone: typeof MEETING_TZ;
  archived: boolean;
}

export const COHORT_COLS = 'id, name, zoom_link, first_date, meet_time, every_days, archived_at, created_at';

export function cohortOut(r: CohortRow): Cohort {
  const every = Number(r.every_days);
  return {
    id: String(r.id),
    name: String(r.name ?? ''),
    zoomLink: httpsLink(r.zoom_link),
    firstDate: r.first_date ? String(r.first_date).slice(0, 10) : null,
    time: r.meet_time && HHMM.test(String(r.meet_time).slice(0, 5)) ? String(r.meet_time).slice(0, 5) : null,
    everyDays: Number.isInteger(every) && every >= 1 && every <= 90 ? every : 14,
    timezone: MEETING_TZ,
    archived: !!r.archived_at,
  };
}

export interface CohortInput { name?: string; zoomLink?: string | null; firstDate?: string | null; time?: string | null; everyDays?: number }

/**
 * A staff POST (`partial` false: name required) or PATCH (`partial` true: only what is sent) body. Every bad
 * field is named. A link needs a first date (the merged row is checked by the route via `linkNeedsDate`).
 */
export function validCohortInput(body: unknown, partial: boolean): { ok: true; value: CohortInput } | { ok: false; fields: string[] } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, fields: ['body'] };
  const b = body as Record<string, unknown>;
  const fields: string[] = [];
  const value: CohortInput = {};
  if (b.name !== undefined || !partial) {
    const n = typeof b.name === 'string' ? b.name.trim() : '';
    const len = Array.from(n).length;
    if (len < 1 || len > COHORT_NAME_MAX) fields.push('name');
    else value.name = n;
  }
  if (b.zoomLink !== undefined) {
    if (b.zoomLink === null || b.zoomLink === '') value.zoomLink = null;
    else { const l = httpsLink(b.zoomLink); if (l) value.zoomLink = l; else fields.push('zoomLink'); }
  }
  if (b.firstDate !== undefined) {
    if (b.firstDate === null || b.firstDate === '') value.firstDate = null;
    else if (typeof b.firstDate === 'string' && realYmd(b.firstDate)) value.firstDate = b.firstDate;
    else fields.push('firstDate');
  }
  if (b.time !== undefined) {
    if (b.time === null || b.time === '') value.time = null;
    else if (typeof b.time === 'string' && HHMM.test(b.time)) value.time = b.time;
    else fields.push('time');
  }
  if (b.everyDays !== undefined) {
    const n = b.everyDays;
    if (typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 90) value.everyDays = n;
    else fields.push('everyDays');
  }
  if (fields.length) return { ok: false, fields };
  return { ok: true, value };
}

/** The DB row fields for an input (only the ones present). */
export function cohortRowPatch(v: CohortInput): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (v.name !== undefined) out.name = v.name;
  if (v.zoomLink !== undefined) out.zoom_link = v.zoomLink;
  if (v.firstDate !== undefined) out.first_date = v.firstDate;
  if (v.time !== undefined) out.meet_time = v.time;
  if (v.everyDays !== undefined) out.every_days = v.everyDays;
  return out;
}

/** A link with no first date can't produce a meeting: refused (the DB has the same CHECK). */
export function linkNeedsDate(merged: { zoom_link?: unknown; first_date?: unknown }): boolean {
  return !!merged.zoom_link && !merged.first_date;
}

/**
 * What /me shows an online trainee: their cohort's link + meetings, else the season's (411). A frontal
 * trainee gets neither (the caller decides that, this only builds the block).
 */
export interface ZoomBlock {
  source: 'cohort' | 'season';
  cohort: { id: string; name: string } | null;
  zoomLink: string | null;
  time: string | null;
  everyDays: number;
  timezone: typeof MEETING_TZ;
  meetings: Meeting[];
}

export function zoomBlock(
  cohort: Cohort | null,
  season: { zoomLink: string | null; zoomFirstDate: string | null; zoomTime: string | null; zoomEveryDays: number } | null,
  nowMs: number,
): ZoomBlock | null {
  if (cohort && !cohort.archived) {
    return {
      source: 'cohort', cohort: { id: cohort.id, name: cohort.name }, zoomLink: cohort.zoomLink, time: cohort.time,
      everyDays: cohort.everyDays, timezone: MEETING_TZ,
      meetings: cohort.zoomLink ? nextMeetings({ firstDate: cohort.firstDate, time: cohort.time, everyDays: cohort.everyDays }, nowMs) : [],
    };
  }
  if (!season) return null;
  return {
    source: 'season', cohort: null, zoomLink: season.zoomLink, time: season.zoomTime, everyDays: season.zoomEveryDays,
    timezone: MEETING_TZ,
    meetings: season.zoomLink ? nextMeetings({ firstDate: season.zoomFirstDate, time: season.zoomTime, everyDays: season.zoomEveryDays }, nowMs) : [],
  };
}
