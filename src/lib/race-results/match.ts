/**
 * RACE RESULTS v2 (S4, Valencia 2026-12-06 and every race after it). PURE: no DB, no fetch.
 *
 * THE RULE: the official result is the one that counts. A runner's official time is the race_splits
 * 'finish' row at the staff-entry rank (source 'manual'), the row the organizer job, the staff's manual
 * split and the backfill all write (lib/race-live/official-results-server.ts, ./server.ts). Results,
 * places and the podium read that time. The watch is a REFERENCE shown next to it, never a replacement.
 *
 * The watch run of a runner with an official result is found in athlete_activities:
 *   1. same calendar day as the race (events.date, the race's own date). athlete_activities.start_time
 *      is the device's local wall clock written as UTC parts (Convention A, lib/utils.ts), so the date is
 *      read straight off it, never converted;
 *   2. distance within WATCH_DISTANCE_TOLERANCE of the course (when the course length is known);
 *   3. start within WATCH_START_WINDOW_MS of the gun (race_live_config.race_start_at, when set). The gun
 *      is an instant; it is turned into a wall clock in the race's zone AND in Israel's (a watch that never
 *      switched to Spanish time records Israel time), and the nearer of the two counts;
 *   4. one run per physical run: two recordings of the same run (Garmin + Strava, watch + band) collapse
 *      with the same comparison the sync dedup uses (lib/activity-dedup.ts findStoredMatch), Garmin kept.
 * Exactly one candidate left = the watch run. None / more than one = a staff-only flag, nothing guessed.
 *
 * A runner with a watch run and NO official result is listed apart ("unofficial · by the watch"), after the
 * official list and never mixed into it, and never on the podium. Nothing about that status is stored: the
 * moment an official finish lands, the same runner is derived as official and the tag is gone.
 */
import { findStoredMatch } from '@/lib/activity-dedup';
import { RACE_M } from '@/lib/race-live/core';
import { podium } from '@/lib/records/podium';

// ─── thresholds (one place; the tests and the staff screen read these) ──────

/** A run counts as the race when its distance is within ±5% of the course. */
export const WATCH_DISTANCE_TOLERANCE = 0.05;
/** …and it started within ±30 minutes of the gun. */
export const WATCH_START_WINDOW_MS = 30 * 60_000;
/** Official vs watch: a gap above 3 minutes OR above 5% of the official time is flagged (pauses, a watch stopped late). */
export const GAP_FLAG_SEC = 180;
export const GAP_FLAG_RATIO = 0.05;

export const ISRAEL_TZ = 'Asia/Jerusalem';
export const SPAIN_TZ = 'Europe/Madrid';

// ─── the race ────────────────────────────────────────────────────────────────

/** events.race_class → metres. 'ultra' / 'trail' / unknown have no fixed course: the distance check is skipped. */
export const COURSE_M: Record<string, number> = { marathon: RACE_M, half: 21097, '10k': 10000, '5k': 5000 };

/** The course in metres: race_class first, then the first distances[] label ("42.2K", "21,1 km", "10K"). */
export function courseMeters(ev: { race_class?: string | null; distances?: string[] | null } | null): number | null {
  const byClass = ev?.race_class ? COURSE_M[ev.race_class] : undefined;
  if (byClass) return byClass;
  const label = (ev?.distances ?? [])[0];
  const m = typeof label === 'string' ? /(\d+(?:[.,]\d+)?)\s*k/i.exec(label) : null;
  if (!m) return null;
  const km = Number(m[1].replace(',', '.'));
  if (Math.abs(km - 42.2) < 0.3) return RACE_M;
  if (Math.abs(km - 21.1) < 0.2) return COURSE_M.half;
  return km > 0 ? Math.round(km * 1000) : null;
}

/** race_results (163) distance / the records bucket the course belongs to; null = not a records distance. */
export function championDistance(courseM: number | null): '5k' | '10k' | 'half' | 'marathon' | null {
  if (courseM === COURSE_M['5k']) return '5k';
  if (courseM === COURSE_M['10k']) return '10k';
  if (courseM === COURSE_M.half) return 'half';
  if (courseM === COURSE_M.marathon) return 'marathon';
  return null;
}

const isZone = (tz: unknown): tz is string => {
  if (typeof tz !== 'string' || !tz.trim()) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
};

/**
 * The race's zone: race_live_config.race_time_zone (migration 404) when set and valid, else a Valencia race
 * is Spain, else Israel (the club's races are at home unless said otherwise).
 */
export function raceTimeZone(ev: { name?: string | null; location?: string | null } | null, configured?: string | null): string {
  if (isZone(configured)) return configured;
  if (/valencia|valència/i.test(`${ev?.name ?? ''} ${ev?.location ?? ''}`)) return SPAIN_TZ;
  return ISRAEL_TZ;
}

/** An instant's wall clock in `timeZone`, as UTC-parts milliseconds (the frame athlete_activities.start_time is in). */
export function wallClockMs(iso: string, timeZone: string): number | null {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(t));
  const n = (k: string) => Number(parts.find((p) => p.type === k)?.value ?? NaN);
  const ms = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour') % 24, n('minute'), n('second'));
  return Number.isFinite(ms) ? ms : null;
}

/** athlete_activities.start_time (Convention A: local wall clock in UTC parts) → ms. */
export function activityWallMs(startTime: string): number {
  const s = startTime.trim().replace(' ', 'T');
  return Date.parse(/(Z|[+-]\d{2}:?\d{2})$/.test(s) ? s : `${s}Z`);
}

const wallDate = (startTime: string) => {
  const ms = activityWallMs(startTime);
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : '';
};

export interface RaceFrame {
  /** events.date — the race's calendar day where it is run. */
  date: string;
  /** race_live_config.race_start_at, or null when the gun was never set (the start check is skipped). */
  gunAt: string | null;
  timeZone: string;
  courseM: number | null;
}

// ─── the watch ───────────────────────────────────────────────────────────────

export type WatchSource = 'garmin' | 'strava' | 'apple' | 'other';

export interface WatchRun {
  id: string;
  athleteId: string;
  /** Convention A wall clock. */
  startTime: string;
  distanceM: number;
  /** Moving time (athlete_activities.duration). */
  movingSec: number;
  /** Wall-clock time, pauses included (elapsed_duration, migration 166); null when unknown. */
  elapsedSec: number | null;
  source: WatchSource;
  /** has_polyline: the run has a map. */
  hasMap: boolean;
}

/** A race is timed on the wall clock: elapsed when known, else moving. */
export const watchSeconds = (r: Pick<WatchRun, 'elapsedSec' | 'movingSec'>) =>
  Math.round(r.elapsedSec && r.elapsedSec > 0 ? r.elapsedSec : r.movingSec);

export interface WatchRef {
  activityId: string;
  source: WatchSource;
  startTime: string;
  distanceM: number;
  sec: number;
  /** Seconds per km over the watch's own distance; null without one. */
  paceSecPerKm: number | null;
  /** The run has a polyline: the map is /activities/{activityId}. */
  hasMap: boolean;
  /** Start minus gun, in the zone that fit best; null when the gun is not set. */
  startOffsetSec: number | null;
}

/** Signed start − gun in seconds, in the race zone or Israel's, whichever is nearer. null = no gun. */
export function startOffsetSec(startTime: string, frame: Pick<RaceFrame, 'gunAt' | 'timeZone'>): number | null {
  if (!frame.gunAt) return null;
  const run = activityWallMs(startTime);
  if (!Number.isFinite(run)) return null;
  const offsets = [...new Set([frame.timeZone, ISRAEL_TZ])]
    .map((tz) => wallClockMs(frame.gunAt!, tz))
    .filter((g): g is number => g !== null)
    .map((g) => Math.round((run - g) / 1000));
  if (!offsets.length) return null;
  return offsets.reduce((best, o) => (Math.abs(o) < Math.abs(best) ? o : best));
}

export function toRef(r: WatchRun, frame: Pick<RaceFrame, 'gunAt' | 'timeZone'>): WatchRef {
  const sec = watchSeconds(r);
  return {
    activityId: r.id, source: r.source, startTime: r.startTime, distanceM: Math.round(r.distanceM), sec,
    paceSecPerKm: r.distanceM > 0 && sec > 0 ? Math.round(sec / (r.distanceM / 1000)) : null,
    hasMap: r.hasMap, startOffsetSec: startOffsetSec(r.startTime, frame),
  };
}

/** Which of two recordings of one run to keep: Garmin (the sync's twin rule), then the one with a map, then the longer. */
const SOURCE_ORDER: Record<WatchSource, number> = { garmin: 0, strava: 1, apple: 2, other: 3 };
function preferred(a: WatchRun, b: WatchRun): number {
  return SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source]
    || Number(b.hasMap) - Number(a.hasMap)
    || watchSeconds(b) - watchSeconds(a)
    || a.id.localeCompare(b.id);
}

/** One row per physical run: findStoredMatch (the sync dedup's comparison) against what is already kept. */
export function dedupeRuns(runs: WatchRun[]): WatchRun[] {
  const kept: Array<{ start_time: string; distance: number; duration: number; run: WatchRun }> = [];
  for (const r of [...runs].sort(preferred)) {
    const twin = findStoredMatch(kept, r.startTime, r.distanceM, watchSeconds(r) || null);
    if (!twin) kept.push({ start_time: r.startTime, distance: r.distanceM, duration: watchSeconds(r), run: r });
  }
  return kept.map((k) => k.run);
}

/** The runner's race-day runs that could be the race (rules 1–4 above), best first. */
export function raceDayCandidates(runs: WatchRun[], frame: RaceFrame): WatchRun[] {
  const fit = runs.filter((r) => {
    if (wallDate(r.startTime) !== frame.date) return false;
    if (watchSeconds(r) <= 0) return false;
    if (frame.courseM) {
      if (!(r.distanceM > 0)) return false;
      if (Math.abs(r.distanceM - frame.courseM) / frame.courseM > WATCH_DISTANCE_TOLERANCE) return false;
    }
    const off = startOffsetSec(r.startTime, frame);
    if (off !== null && Math.abs(off) * 1000 > WATCH_START_WINDOW_MS) return false;
    return true;
  });
  return dedupeRuns(fit);
}

/** Official vs watch, flagged above GAP_FLAG_SEC or GAP_FLAG_RATIO of the official time. */
export function isBigGap(officialSec: number, watchSec: number): boolean {
  const gap = Math.abs(watchSec - officialSec);
  return gap > GAP_FLAG_SEC || (officialSec > 0 && gap / officialSec > GAP_FLAG_RATIO);
}

// ─── one runner ──────────────────────────────────────────────────────────────

/** Staff decisions (race_result_links, migration 404). */
export type Decision =
  | { kind: 'attach'; activityId: string }
  | { kind: 'no_run' }
  | { kind: 'hide' };

export type StaffFlag = 'no_run' | 'multiple_candidates' | 'big_gap' | 'attached_run_missing';

export interface RunnerInput {
  athleteId: string;
  name: string;
  bib: string | null;
  optOut: boolean;
  /** The official finish, when there is one (race_splits finish, source 'manual'). */
  officialSec: number | null;
  /** This runner's runs around the race day (the loader takes a ±1 day net; the rules pick the day). */
  runs: WatchRun[];
  decision: Decision | null;
}

export type RowStatus = 'official' | 'unofficial' | 'none' | 'hidden';

export interface DerivedRow {
  athleteId: string;
  name: string;
  bib: string | null;
  optOut: boolean;
  status: RowStatus;
  officialSec: number | null;
  officialPaceSecPerKm: number | null;
  /** The watch run shown as a reference (official rows) or as the time (unofficial rows). */
  watch: WatchRef | null;
  /** watch − official, when both exist (positive = the watch is slower). */
  gapSec: number | null;
  /** Staff only. */
  flags: StaffFlag[];
  /** Staff only: every race-day candidate, so the right one can be attached by hand. */
  candidates: WatchRef[];
  decision: Decision | null;
}

export function deriveRow(input: RunnerInput, frame: RaceFrame): DerivedRow {
  const cands = raceDayCandidates(input.runs, frame);
  const flags: StaffFlag[] = [];
  let watch: WatchRun | null = null;
  const d = input.decision;
  if (d?.kind === 'attach') {
    watch = input.runs.find((r) => r.id === d.activityId) ?? null;
    if (!watch) flags.push('attached_run_missing');
  } else if (d?.kind === 'no_run' || d?.kind === 'hide') {
    watch = null;
  } else if (cands.length === 1) {
    watch = cands[0];
  } else if (cands.length > 1) {
    flags.push('multiple_candidates');
  } else if (input.officialSec !== null) {
    flags.push('no_run');
  }
  const ref = watch ? toRef(watch, frame) : null;
  const official = input.officialSec !== null && input.officialSec > 0 ? Math.round(input.officialSec) : null;
  const gapSec = official !== null && ref ? ref.sec - official : null;
  if (official !== null && ref && isBigGap(official, ref.sec)) flags.push('big_gap');
  const status: RowStatus = official !== null ? 'official' : d?.kind === 'hide' ? 'hidden' : ref ? 'unofficial' : 'none';
  return {
    athleteId: input.athleteId, name: input.name, bib: input.bib, optOut: input.optOut, status,
    officialSec: official,
    officialPaceSecPerKm: official !== null && frame.courseM ? Math.round(official / (frame.courseM / 1000)) : null,
    watch: ref, gapSec, flags, candidates: cands.map((c) => toRef(c, frame)), decision: d,
  };
}

// ─── the lists ───────────────────────────────────────────────────────────────

export interface Placed<T> { place: number; row: T }

/** Competition ranking (1, 1, 3) on a time; ties by bib, then name. */
function placeBy<T extends DerivedRow>(rows: T[], sec: (r: T) => number): Placed<T>[] {
  const sorted = [...rows].sort((a, b) => sec(a) - sec(b) || String(a.bib ?? '').localeCompare(String(b.bib ?? '')) || a.name.localeCompare(b.name));
  let place = 0;
  return sorted.map((row, i) => {
    if (i === 0 || sec(row) !== sec(sorted[i - 1])) place = i + 1;
    return { place, row };
  });
}

export interface RaceResultsLists {
  /** Ranked by the official time. The only list places, the podium and records come from. */
  official: Placed<DerivedRow>[];
  /** Ranked by the watch, apart from (and after) the official list. Never on the podium or in records. */
  unofficial: Placed<DerivedRow>[];
  /** On the roster, no time of either kind. */
  noTime: DerivedRow[];
  /** Top three of the OFFICIAL list (the records podium's tie rules: equal times share a place). */
  podium: Array<{ place: 1 | 2 | 3; tied: boolean; athleteId: string }>;
}

export function buildLists(rows: DerivedRow[], podiumKey = 'race'): RaceResultsLists {
  const official = placeBy(rows.filter((r) => r.status === 'official'), (r) => r.officialSec!);
  const unofficial = placeBy(rows.filter((r) => r.status === 'unofficial'), (r) => r.watch!.sec);
  const noTime = rows.filter((r) => r.status === 'none').sort((a, b) => a.name.localeCompare(b.name));
  const pod = podium(podiumKey, official.map((p) => ({ athleteId: p.row.athleteId, name: p.row.name, seconds: p.row.officialSec!, date: null, source: 'auto' as const })));
  return { official, unofficial, noTime, podium: pod.rows.map((r) => ({ place: r.place, tied: r.tied, athleteId: r.entry.athleteId })) };
}

// ─── club records (c): the official time replaces the watch on the race's own bucket ──

/** race_results (163) distance → the records bucket key (lib/prs/pr-buckets.ts). */
export const RECORD_BUCKET: Record<string, string> = { '5k': '5k', '10k': '10k', half: 'hm', marathon: 'fm' };

export interface OfficialRecordTime { bucket: string; seconds: number }

/**
 * A records table entry set on a run that has an official result for that bucket reads the official time,
 * and the table is re-sorted. Only the bucket of the race's own distance: a marathon's 10K split stays the watch's.
 */
export function withOfficialRecordTimes<T extends { activityId: string | null; seconds: number; date: string | null; name: string }>(
  bucketKey: string, entries: T[], official: Map<string, OfficialRecordTime>,
): Array<T & { officialTime?: true }> {
  const out = entries.map((e) => {
    const o = e.activityId ? official.get(e.activityId) : undefined;
    return o && o.bucket === bucketKey && o.seconds > 0 ? { ...e, seconds: o.seconds, officialTime: true as const } : e;
  });
  return out.sort((a, b) => a.seconds - b.seconds || (a.date ?? '9999').localeCompare(b.date ?? '9999') || a.name.localeCompare(b.name));
}
