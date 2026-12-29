import type { createServerClient } from '@/lib/supabase/server';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { buildPlannedWorkout, type ActualActivity } from '@/lib/academy/adherence';
import type { BlockReport } from '@/lib/academy/execution';
import type { Lap } from '@/lib/academy/segments';
import { keptCopies } from '@/lib/academy/twins';
import { isRunType, RUNS_ONLY_OR } from '@/lib/activities/sport';
import { CLUB_SCOPE_ID, resolveClubScope } from '@/lib/features/flags';
import { enablementRows, readEnablementRows } from '@/lib/features/server';
import { isNotRun } from '@/lib/plans/run-of-day';
import { isQualityWorkout } from '@/lib/plans/session-summary';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { activityLocalDateStr, addDaysToDateStr, israelToday } from '@/lib/utils';
import { readRunMatches } from './run-match';

/**
 * One workout recorded in pieces (item 149): the warm-up, the main part and the cool-down, each a recording of its own,
 * are graded together, and matched to the plan as one (the saved match changes). Every recording stays as it is, so km,
 * records, badges and the feed see nothing new. The grade is the main part's; the short ones have none, as before (satellite.ts).
 *
 * Off until the club's switch `athlete_workout_pieces` is on, and then only for runs from the day after it was turned on.
 */
export const PIECES_FEATURE = 'athlete_workout_pieces' as const;

/** Longer between two recordings than this, and they are two runs. */
const GAP_MS = 20 * 60_000;
/** Watches round: the next recording may start this much before the last one ends. */
const OVERLAP_MS = 60_000;
/** A warm-up or a cool-down is not longer than this. */
const SIDE_MAX_M = 6000;
/** Together they may be this much over the plan, as the grading itself allows. */
const OVER = 1.15;

export interface PieceRun {
  id: string;
  start_time: string;
  distance?: number | null;
  duration?: number | null;
  moving_duration?: number | null;
  activity_type?: string | null;
  source?: string | null;
  garmin_workout_id?: string | number | null;
}
export interface Pieces<T extends PieceRun = PieceRun> { main: T; before: T | null; after: T | null; workout: ParsedWorkout }
type Db = ReturnType<typeof createServerClient>;
type TiedTo = (id: string) => string | null | undefined;

const num = (v: unknown) => Number(v) || 0;
const start = (r: PieceRun) => Date.parse(`${String(r.start_time).slice(0, 19)}Z`);
const gap = (a: PieceRun, b: PieceRun) => start(b) - (start(a) + num(a.duration) * 1000);
const moving = (r: PieceRun) => num(r.moving_duration) || num(r.duration);
const some = (steps: WorkoutStep[], is: (s: WorkoutStep) => boolean): boolean => steps.some((s) => is(s) || some(s.repeatSteps ?? [], is));
const all = <T extends PieceRun>(p: Pieces<T>): T[] => [p.before, p.main, p.after].filter((r): r is T => !!r);

/** The first day whose runs are graded together, or null: off, or the switch could not be read (`orThrow`: then it throws). */
export async function piecesSince(db: Db, opts: { orThrow?: boolean } = {}): Promise<string | null> {
  try {
    const read = opts.orThrow ? await readEnablementRows([PIECES_FEATURE], db) : null;
    if (read?.failed) throw new Error('the switch of workouts in pieces was not read');
    const rows = (read ? read.rows : await enablementRows(PIECES_FEATURE, db)) ?? [];
    if (!resolveClubScope(PIECES_FEATURE, rows)) return null;
    const at = Date.parse(rows.find((r) => r.scope_type === 'club' && r.scope_id === CLUB_SCOPE_ID)?.set_at ?? '');
    return Number.isNaN(at) ? null : addDaysToDateStr(israelToday(new Date(at)), 1);
  } catch (err) {
    if (opts.orThrow) throw err;
    return null;
  }
}

/**
 * The recordings that are surely one workout, or null. `day`: one runner's recordings of one day. `plan`: that day's
 * workouts. `tiedTo`: the workout a recording is matched to. In any doubt they stay apart:
 *  - the day has one running workout, and it is not optional; none of them is matched to another, or came from another one on the watch;
 *  - one recording is the main part, more than half of it all, with at most one shorter one right before it and one right after;
 *  - the main part alone is short of the plan and together they are not over it: a run that did its plan has no missing pieces,
 *    so the club's run and a second run stay two;
 *  - a hard workout takes a warm-up or a cool-down only where its plan has one.
 */
export function piecesOf<T extends PieceRun>(day: T[], plan: ParsedWorkout[], tiedTo: TiedTo = () => null): Pieces<T> | null {
  const sessions = plan.filter((w) => !isNotRun(w));
  const workout = sessions[0];
  if (sessions.length !== 1 || workout.optional) return null;
  const recorded = day.filter((r) => isRunType(r.activity_type) && num(r.distance) > 0 && num(r.duration) > 0);
  const copies = keptCopies(recorded);
  const runs = recorded.filter((r) => !copies.has(r.id))
    .sort((a, b) => start(a) - start(b));
  if (runs.length < 2) return null;
  const main = runs.reduce((a, b) => (num(b.distance) > num(a.distance) ? b : a));
  const at = runs.indexOf(main);
  const near = (i: number) => i >= 0 && i + 1 < runs.length && gap(runs[i], runs[i + 1]) <= GAP_MS;
  const before = near(at - 1) ? runs[at - 1] : null;
  const after = near(at) ? runs[at + 1] : null;
  const pieces = { main, before, after, workout };
  const list = all(pieces);
  if (list.length < 2 || (before && near(at - 2)) || (after && near(at + 1))) return null;
  if (list.some((r, i) => i > 0 && gap(list[i - 1], r) < -OVERLAP_MS)) return null;

  // A match on a dropped copy is the kept recording's, as in matchesOfKept.
  const ofCopy = (r: T) => [...copies].filter(([, kept]) => kept === r.id).map(([id]) => tiedTo(id)).find(Boolean);
  const tied = (r: T) => tiedTo(r.id) ?? ofCopy(r) ?? workout.workoutKey;
  if (list.some((r) => tied(r) !== workout.workoutKey)) return null;
  for (const side of list) {
    if (side === main) continue;
    if (num(side.distance) > SIDE_MAX_M) return null;
    if (side.garmin_workout_id && String(side.garmin_workout_id) !== String(main.garmin_workout_id ?? '')) return null;
  }
  const steps = workout.steps ?? [];
  if (isQualityWorkout(workout)) {
    if (before && !some(steps, (s) => s.type === 'warmup')) return null;
    if (after && !some(steps, (s) => s.type === 'cooldown')) return null;
  }

  const planned = buildPlannedWorkout(workout, activityLocalDateStr(main.start_time));
  const byDistance = !!workout.distanceMinKm || some(steps, (s) => s.durationType === 'distance');
  if (!byDistance && planned.durationEstimated) return null;
  const size = (r: T) => (byDistance ? num(r.distance) : moving(r));
  const [low, high] = byDistance ? [planned.distanceMin, planned.distanceMax] : [planned.durationSec, planned.durationMaxSec ?? planned.durationSec];
  const whole = list.reduce((sum, r) => sum + size(r), 0);
  if (!(low > 0) || size(main) >= low || size(main) * 2 <= whole || whole > high * OVER) return null;
  return pieces;
}

/** The pieces as one run: its figures, for the grading only. */
export function together(p: Pieces): { distance: number; duration: number; movingDuration: number; averagePace: number } {
  const sum = (of: (r: PieceRun) => number) => all(p).reduce((t, r) => t + of(r), 0);
  const distance = sum((r) => num(r.distance));
  const movingDuration = sum(moving);
  return { distance, duration: sum((r) => num(r.duration)), movingDuration, averagePace: Math.round((movingDuration / distance) * 1000) };
}

/** Sent beside a grade that is of several recordings: their km, one decimal, and how many they were. */
export interface TogetherFacts { togetherKm?: number; togetherPieces?: number }

/** Nothing at all for a run graded alone, so its answer is the one it always was. */
export function togetherFacts(p: Pieces | null): TogetherFacts {
  return p ? { togetherKm: Math.round(together(p).distance / 100) / 10, togetherPieces: all(p).length } : {};
}

/** The main part's laps with each short piece as one lap at its place. No laps of the main part: none at all, as before. */
export function lapsTogether<L extends Lap>(laps: L[], p: Pieces | null | undefined): L[] {
  if (!p || !laps.length) return laps;
  const lap = (r: PieceRun | null) => (r ? [{ distance: num(r.distance), duration: moving(r), averagePace: Math.round((moving(r) / num(r.distance)) * 1000) } as L] : []);
  return [...lap(p.before), ...laps, ...lap(p.after)];
}

/** Blocks found on `lapsTogether`, at their place on the main part's own recording: that is the chart they are drawn on. */
export function blocksOnMain(report: BlockReport, p: Pieces | null): BlockReport {
  const from = num(p?.before?.distance);
  if (!from) return report;
  const at = (m: number) => Math.max(0, m - from);
  return { ...report, blocks: report.blocks.map((b) => (b.window ? { ...b, window: { ...b.window, startM: at(b.window.startM), endM: at(b.window.endM) } } : b)) };
}

const dayOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();

function byDay<T extends { start_time: string }>(rows: T[], since: string): Map<string, T[]> {
  const days = new Map<string, T[]>();
  for (const r of rows) {
    const date = activityLocalDateStr(r.start_time);
    if (date >= since) days.set(date, [...(days.get(date) ?? []), r]);
  }
  return days;
}

/** One runner's plan week with its pieces put together: the main part has all the figures, and the short ones are not runs beside it. */
export function joinWeek<T extends ActualActivity>(
  acts: T[],
  o: { since: string | null; rows: PieceRun[]; workouts: ParsedWorkout[]; attribution?: Map<string, string[]> },
): { acts: T[]; pieces: Map<string, Pieces> } {
  const pieces = new Map<string, Pieces>();
  if (!o.since) return { acts, pieces };
  const key = new Map([...(o.attribution ?? [])].flatMap(([k, ids]) => ids.map((id) => [id, k] as const)));
  const ids = new Set(acts.map((a) => a.id));
  const gone = new Set<string>();
  for (const [date, rows] of byDay(o.rows.filter((r) => ids.has(r.id)), o.since)) {
    const p = rows.length > 1 ? piecesOf(rows, o.workouts.filter((w) => w.dayOfWeek === dayOf(date)), (id) => key.get(id)) : null;
    if (!p) continue;
    pieces.set(p.main.id, p);
    for (const r of all(p)) if (r !== p.main) gone.add(r.id);
  }
  if (!pieces.size) return { acts, pieces };
  return { pieces, acts: acts.filter((a) => !gone.has(a.id)).map((a) => { const p = pieces.get(a.id); return p ? { ...a, ...together(p), pieces: all(p).length } : a; }) };
}

/** The week's free recordings as the matcher should see them: the main part by the length of the whole, the short ones not at all. */
export function forMatching<T extends PieceRun & { distance: number | null }>(free: T[], week: T[], workouts: ParsedWorkout[], since: string | null, tiedTo: TiedTo): T[] {
  if (!since) return free;
  const isFree = new Set(free.map((r) => r.id));
  const length = new Map<string, number | null>();
  for (const [date, rows] of byDay(week, since)) {
    const p = rows.length > 1 ? piecesOf(rows, workouts.filter((w) => w.dayOfWeek === dayOf(date)), tiedTo) : null;
    if (!p || !all(p).every((r) => isFree.has(r.id))) continue;
    for (const r of all(p)) length.set(r.id, r === p.main ? together(p).distance : null);
  }
  return free.flatMap((r) => (!length.has(r.id) ? [r] : length.get(r.id) == null ? [] : [{ ...r, distance: length.get(r.id)! }]));
}

const COLUMNS = 'id, athlete_id, start_time, distance, duration, moving_duration, activity_type, source, garmin_workout_id';

/**
 * For the screens that grade run by run: the pieces `row` is the main part of, given its day's workouts. Reads only for
 * runs from the first day on. What could not be read is graded alone, as before (`orThrow`: it throws).
 */
export async function loadPieces(
  db: Db, rows: Array<{ id: string; athlete_id: string; start_time: string }>, since: string | null,
  opts: { orThrow?: boolean } = {},
): Promise<(row: { id: string; athlete_id: string; start_time: string }, dayPlan: ParsedWorkout[]) => Pieces | null> {
  const none = () => null;
  const dates = since ? rows.map((r) => activityLocalDateStr(r.start_time)).filter((d) => d >= since).sort() : [];
  if (!dates.length) return none;
  try {
    const wanted = rows.filter((r) => activityLocalDateStr(r.start_time) >= since!);
    const read = await fetchAllRows<PieceRun & { athlete_id: string }>((from, to) => db.from('athlete_activities').select(COLUMNS).or(RUNS_ONLY_OR)
      .in('athlete_id', [...new Set(wanted.map((r) => r.athlete_id))])
      .gte('start_time', `${dates[0]}T00:00:00Z`).lte('start_time', `${dates[dates.length - 1]}T23:59:59Z`)
      .order('id').range(from, to).returns<Array<PieceRun & { athlete_id: string }>>());
    const keyOf = (r: { athlete_id: string; start_time: string }) => `${r.athlete_id}|${activityLocalDateStr(r.start_time)}`;
    const days = new Map<string, PieceRun[]>();
    for (const r of read) days.set(keyOf(r), [...(days.get(keyOf(r)) ?? []), r]);
    const several = wanted.flatMap((r) => { const day = days.get(keyOf(r)) ?? []; return day.length > 1 ? day.map((x) => x.id) : []; });
    if (!several.length) return none;
    const ties = await readRunMatches(db, [...new Set(several)]);
    return (row, dayPlan) => {
      const p = activityLocalDateStr(row.start_time) >= since! ? piecesOf(days.get(keyOf(row)) ?? [], dayPlan, (id) => ties.get(id)?.workoutKey) : null;
      return p?.main.id === row.id ? p : null;
    };
  } catch (err) {
    if (opts.orThrow) throw err;
    return none;
  }
}
