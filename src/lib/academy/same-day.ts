import type { ParsedWorkout } from '@/lib/ai/types';
import { isStrengthSession } from '@/lib/activities/strength-adherence';
import { addDaysToDateStr } from '@/lib/utils';
import { clubDaySessions, daySessions, showsWorkoutsApart, tellsClubWorkoutsApart, tellsWorkoutsApart } from '@/lib/plans/day-sessions';
import { assessWorkout, averageScore, buildPlannedWorkout, pickActivityForDay, type ActualActivity, type AdherenceTolerances, type PlannedWorkout, type WeekAdherence, type WorkoutAdherence } from './adherence';
import { isRunType } from './load';
import { mainWorkoutOf } from './trainee-today';

/**
 * The second workout of a day, in a trainee's own week, from the start day on (plans/second-workout-from.ts). Every
 * list keeps one row a date, because the phones key their rows by it; the day's other workouts travel beside that row.
 *
 * Which run is whose is only what `activity_plan_matches` says: the feed and the run page grade by it, so the week, the
 * coach's grid and the accuracy agree with them. A run with no stored match is put on neither: the day's row is `notJudged`.
 *
 * A day that is only shown (SECOND_WORKOUT_SHOWN_FROM) is told to a caller that asks for it: its row stays graded as it
 * always was, its other workouts are listed with their own runs, and no count knows them.
 */

/** A week's counts over all its workouts. One that could not be judged is in neither count. */
export interface AllWorkouts {
  plannedCount: number;
  completedCount: number;
  completionRate: number;
  /** null = every one judged was run with no distance (adherence.ts averageScore). */
  avgScore: number | null;
  notJudgedCount: number;
}

export type OtherRow = WorkoutAdherence;
type Placed = ReadonlyMap<string, string[]>;

export function weekOfAll(rows: OtherRow[]): AllWorkouts {
  const prescribed = rows.filter((w) => !w.planned.optional);
  const judged = prescribed.filter((w) => !w.notJudged);
  const completedCount = judged.filter((w) => w.completed).length;
  return {
    plannedCount: judged.length,
    completedCount,
    completionRate: judged.length ? completedCount / judged.length : 0,
    avgScore: judged.length ? averageScore(judged) : 0,
    notJudgedCount: prescribed.length - judged.length,
  };
}

interface Other { date: string; raw: ParsedWorkout; keys: ReadonlySet<string | undefined>; run: ActualActivity | null; onlyShown: boolean }

/** For the days that are only shown: when each run began (ms), and the runs whose match is certain, not a guess. */
export interface ShownDays { startOf: ReadonlyMap<string, number>; sure: ReadonlySet<string> }
/** Recorded this soon after one another, runs are pieces of one. */
const SAME_OUTING_MS = 10 * 60_000;

/** Is this run a piece of the outing that holds `other`? */
function oneOuting(run: ActualActivity, other: ActualActivity, day: ActualActivity[], startOf: ReadonlyMap<string, number>): boolean {
  const timed = day.flatMap((r) => {
    const start = startOf.get(r.id);
    return start == null ? [] : [{ id: r.id, start, end: start + Math.max(r.duration, r.movingDuration ?? 0) * 1000 }];
  }).sort((a, b) => a.start - b.start);
  const outings: Array<{ ids: string[]; end: number }> = [];
  for (const r of timed) {
    const last = outings.at(-1);
    if (last && r.start - last.end <= SAME_OUTING_MS) { last.ids.push(r.id); last.end = Math.max(last.end, r.end); } else outings.push({ ids: [r.id], end: r.end });
  }
  return outings.some((x) => x.ids.length > 1 && x.ids.includes(run.id) && x.ids.includes(other.id));
}

export interface SecondWorkouts {
  /** The workout that is the row of its day (plannedForWeek), where it is not the day's first. */
  rowOf: ReadonlyMap<number, ParsedWorkout>;
  /** The dates whose row is not known: a run of the day is matched to no workout. */
  unknown: ReadonlySet<string>;
  /** The stored matches as assessWeek takes them: a row never takes a run that is another workout's. */
  placed: Map<string, string[]>;
  others: Other[];
  /** The keys of this week's workouts: a stored match to any other key says nothing. */
  weekKeys: ReadonlySet<string>;
  /** By date: the workouts of a day that has more than one, each a list of its parts. */
  days: ReadonlyMap<string, ParsedWorkout[][]>;
}

/**
 * The days of this week with two workouts, or null: then the week is graded as it always was. `own`: the week is the
 * trainee's own; the club's has a start day of its own, and only a morning and an evening are two there. The day's row is its first workout; the second only when it has a run of its own and
 * the first has none, and no other run of the day may be the first's. Then nobody knows (`unknown`).
 */
export function secondWorkouts(workouts: ParsedWorkout[], weekStart: string, o: { own: boolean; runs: ActualActivity[]; stored?: Placed; shown?: ShownDays }): SecondWorkouts | null {
  const counts = o.own ? tellsWorkoutsApart : tellsClubWorkoutsApart;
  const told = o.shown && o.own ? showsWorkoutsApart : counts;
  if (!told(addDaysToDateStr(weekStart, 6))) return null;
  const runs = o.runs.filter((r) => isRunType(r.activityType));
  const byId = new Map(runs.map((r) => [r.id, r]));
  const weekKeys = new Set(workouts.flatMap((w) => w.workoutKey ?? []));
  const claimed = new Set([...(o.stored ?? [])].flatMap(([key, ids]) => (weekKeys.has(key) ? ids : [])));
  const runOf = (w: ParsedWorkout) => byId.get((w.workoutKey && o.stored?.get(w.workoutKey)?.[0]) || '') ?? null;
  const rowOf = new Map<number, ParsedWorkout>();
  const placed = new Map(o.stored ?? []);
  const others: Other[] = [];
  const unknown = new Set<string>();
  const days = new Map<string, ParsedWorkout[][]>();
  for (const dow of new Set(workouts.map((w) => w.dayOfWeek))) {
    const date = addDaysToDateStr(weekStart, dow);
    if (!told(date)) continue;
    const day = workouts.filter((w) => w.dayOfWeek === dow);
    const sessions = o.own ? daySessions(day) : clubDaySessions(day);
    if (sessions.length < 2 || day.some((w) => !w.workoutKey)) continue;
    const first = sessions.find((parts) => parts.includes(day[0]))!;
    const partRun = (parts: ParsedWorkout[]) => parts.find((w) => !w.optional && runOf(w)) ?? parts.find((w) => runOf(w));
    const firstRun = partRun(first);
    if (!counts(date)) {
      days.set(date, sessions);
      const ofDay = runs.filter((r) => r.date === date);
      const its = firstRun ? runOf(firstRun) : pickActivityForDay(buildPlannedWorkout(day[0], date), ofDay);
      for (const parts of sessions) {
        if (parts === first) continue;
        const raw = partRun(parts) ?? mainWorkoutOf(parts) ?? parts[0];
        const run = runOf(raw);
        // A piece of the first one's run is no word about this one.
        const piece = !!run && !!its && !o.shown!.sure.has(run.id) && oneOuting(run, its, ofDay, o.shown!.startOf);
        if (piece) for (const w of parts) placed.delete(w.workoutKey!);
        others.push({ date, raw, keys: new Set(parts.map((w) => w.workoutKey)), run: piece ? null : run, onlyShown: true });
      }
      continue;
    }
    const free = runs.filter((r) => r.date === date && !claimed.has(r.id));
    const ran = sessions.filter((parts) => parts !== first && partRun(parts));
    let row = day[0];
    if (firstRun) placed.set(row.workoutKey!, [runOf(firstRun)!.id]);
    else if (free.length) unknown.add(date);
    else if (ran.length) {
      const it = ran.map((parts) => partRun(parts)!).find((w) => !w.optional && !isStrengthSession(w.name));
      // Only an optional one was run, or the first is strength work, which no run can speak for: the day stays as it was.
      if (!it || first.some((w) => isStrengthSession(w.name))) continue;
      row = it;
      rowOf.set(dow, it);
    }
    days.set(date, sessions);
    for (const parts of sessions) {
      if (parts.includes(row)) continue;
      const raw = partRun(parts) ?? mainWorkoutOf(parts) ?? parts[0];
      others.push({ date, raw, keys: new Set(parts.map((w) => w.workoutKey)), run: runOf(raw), onlyShown: false });
    }
  }
  return others.length ? { rowOf, unknown, placed, others, weekKeys, days } : null;
}

/** A run this far over its own workout was more than that workout. */
const OVER = 1.1;
/** A run of this share of two workouts together may have been both. */
const BOTH = 0.9;

/** Whether this run was that workout alone. Unsure in distance or in time is no. */
function clearlyOnly(run: ActualActivity, its: PlannedWorkout, other: PlannedWorkout): boolean {
  const { distance } = run;
  const time = run.movingDuration ?? run.duration;
  if (!its.distanceMax || !other.distanceMin) return false;
  if (distance > its.distanceMax * OVER || distance >= (its.distanceMin + other.distanceMin) * BOTH) return false;
  return !(time && its.durationSec && other.durationSec && time >= (its.durationSec + other.durationSec) * BOTH);
}

/**
 * The day's workouts that have no row, each graded by the run matched to it (`week` is assessWeek's over the rows).
 * One without a run was missed on a day with no run, or when each run of the day is matched to another workout and
 * was clearly that one alone. Anything else is `notJudged`: neither done nor missed.
 */
export function otherRows(second: SecondWorkouts | null, stored: Placed | undefined, week: WeekAdherence, runs: ActualActivity[], tolerances?: AdherenceTolerances): Array<{ raw: ParsedWorkout; row: OtherRow; onlyShown: boolean }> {
  if (!second) return [];
  // A session before the runner joined has no row, and so has none beside it.
  const dates = new Set(week.workouts.map((w) => w.date));
  const taken = new Set(week.workouts.flatMap((w) => (w.actual ? [w.actual.id] : [])));
  const others = second.others.filter((x) => dates.has(x.date))
    .map((x) => ({ ...x, planned: buildPlannedWorkout(x.raw, x.date),
      // Only shown: the date's row may hold this very run, as it always did. Its own sheet and the run page say it is this one's.
      actual: x.run && (x.onlyShown || !taken.has(x.run.id)) ? x.run : null }));
  const all = [...week.workouts, ...others];
  return others.map(({ raw, planned, keys, actual, run, onlyShown }) => {
    const row = assessWorkout(planned, actual, tolerances);
    const elsewhere = new Set([...(stored ?? [])].filter(([key]) => !keys.has(key) && (onlyShown || second.weekKeys.has(key))).flatMap(([, ids]) => ids));
    const missed = !run && !isStrengthSession(planned.name)
      && runs.every((r) => r.date !== planned.date || !isRunType(r.activityType) || elsewhere.has(r.id))
      && all.every((w) => !w.actual || w.actual.date !== planned.date || clearlyOnly(w.actual, w.planned, planned));
    return { raw, row: actual || missed ? row : { ...row, notJudged: true as const }, onlyShown };
  });
}
