import { byPlace, dayRank } from '@/lib/plans/day-order';
import { clubDaySessions } from './day-sessions';
import type { ParsedWorkout } from '@/lib/ai/types';
import { activityLocalDay } from '@/lib/utils';
import { classifyWorkout, isQualityWorkout } from '@/lib/plans/session-summary';

export interface MatchableActivity {
  id: string;
  start_time: string;
  distance: number | null;
  activity_name?: string | null;
  /** "10 × 1600" when the watch ran a workout with repeats (migration 165). */
  workout_title?: string | null;
}

export interface ActivityPartMatch {
  activityId: string;
  workoutKey: string;
  score: number;
  evidence: {
    activityDistanceM: number | null;
    expectedDistanceM: number | null;
    distanceDifferenceM: number | null;
    distanceToleranceM: number | null;
    activityOrder: number;
    partIndex: number;
    matchedNameTokens: string[];
    /** 0 = ran on the planned day, 1 = shifted by a day, 2 = two days early. See DAY_SHIFT_SCORE. */
    dayDelta: number;
    plannedDayOfWeek: number;
  };
}

/**
 * Starting score for a pair on the planned day, and for one shifted by a day.
 *
 * Attribution used to require an exact date, which meant an athlete who moved
 * Tuesday's intervals to Wednesday was recorded as having skipped Tuesday AND run
 * something unplanned on Wednesday. Measured against production, 41 unclaimed plan
 * slots had an unused activity sitting exactly one day away.
 *
 * A shifted day is allowed but heavily penalised rather than accepted outright, so
 * whenever an activity does exist on the planned day it always wins the slot —
 * greedy assignment takes the highest-scoring pair first. The 18-point handicap
 * also means a shifted pair only clears the 45 threshold when the distance is a
 * genuinely close fit (within ~1.3× tolerance), not merely because both days had
 * a run in them.
 */
const SAME_DAY_SCORE = 30;
const DAY_SHIFT_SCORE = 12;
/**
 * Early by two: a runner who does Friday's session on Wednesday (a trip, a race, the
 * pack meeting moved). Late by two is not allowed — two days late is a skipped
 * session and an unrelated run, far more often than a moved one. Lower still than
 * a one-day shift, so whenever a closer day fits it wins, and it only clears the
 * threshold on a genuinely close distance fit.
 */
const EARLY_BY_TWO_SCORE = 6;
const MAX_EARLY_DAYS = 2;
const MAX_LATE_DAYS = 1;

function workoutKind(workout: ParsedWorkout): 'quality' | 'easy' | 'other' {
  if (isQualityWorkout(workout)) return 'quality';
  try {
    return classifyWorkout(workout) === 'easy' ? 'easy' : 'other';
  } catch { return 'other'; }
}

/** Which one of its day a workout is (1 = the first). */
function placeOf(workout: ParsedWorkout, week?: readonly ParsedWorkout[]): number {
  return week ? 1 + week.filter((w) => w.dayOfWeek === workout.dayOfWeek && byPlace(w, workout) < 0).length : dayRank(workout);
}

type HalfOfDay = 'morning' | 'evening';

/** The runner's own clock: before noon, or from 16:00. Between them the hour says nothing. */
function halfOfRun(startTime: string): HalfOfDay | null {
  const hour = Number(/[T ](\d{2}):/.exec(startTime)?.[1] ?? NaN);
  return hour < 12 ? 'morning' : hour >= 16 ? 'evening' : null;
}

/**
 * Workout key -> its half, on the days that are exactly one morning and one evening session and say so. A session saved in parts (a
 * warm-up, a main part, a cool-down) is one, and all its parts are of its half. A day that can be read in two ways has none.
 */
function halvesOf(week: readonly ParsedWorkout[]): Map<string, HalfOfDay> {
  const out = new Map<string, HalfOfDay>();
  for (let day = 0; day <= 6; day++) {
    const list = week.filter((w) => w.dayOfWeek === day && w.steps?.length).sort(byPlace);
    if (list.length < 2 || list.some((w) => !w.workoutKey)) continue;
    const two = clubDaySessions(list);
    // Two sessions, one after the other: a cool-down that stands after the evening one belongs to nobody knows which.
    if (two.length !== 2 || two.flat().some((w, i) => w !== list[i])) continue;
    const [a, b] = two.map(halfSaid);
    if ((a === 'morning' && (b === 'evening' || b === 'open')) || (b === 'evening' && a === 'open')) {
      for (const w of two[0]) out.set(w.workoutKey!, 'morning');
      for (const w of two[1]) out.set(w.workoutKey!, 'evening');
    }
  }
  return out;
}

/** The one beside an "evening" is often saved as `single` or `main` (as buildWeekSessions reads it); a warm-up alone is never a half. */
function halfSaid(session: readonly ParsedWorkout[]): HalfOfDay | 'open' | null {
  const kinds = session.map((w) => w.partKind);
  if (kinds.includes('morning')) return kinds.includes('evening') ? null : 'morning';
  if (kinds.includes('evening')) return 'evening';
  return kinds.some((k) => k === 'single' || k === 'main') ? 'open' : null;
}

/**
 * Run -> the halves of its own day it is as long as, all the parts together (a warm-up and a main part in one recording). It fits none
 * of the parts, so it stays without a workout; a run of a morning hour is asked about the morning only, and so in the evening.
 */
function wholeHalves(runs: readonly MatchableActivity[], week: readonly ParsedWorkout[], halves: Map<string, HalfOfDay>): Map<string, Set<HalfOfDay>> {
  const out = new Map<string, Set<HalfOfDay>>();
  for (const run of runs) {
    const ran = halfOfRun(run.start_time), day = activityLocalDay(run.start_time);
    const fits = (['morning', 'evening'] as const).filter((half) => {
      if (ran && ran !== half) return false;
      const parts = week.filter((w) => w.dayOfWeek === day && !!w.workoutKey && halves.get(w.workoutKey) === half);
      if (parts.length < 2 || parts.some((w) => !w.expectedDistanceM)) return false;
      const sum = parts.reduce((n, w) => n + w.expectedDistanceM!, 0);
      return Math.abs((run.distance ?? 0) - sum) <= Math.max(150, sum * 0.08);
    });
    if (fits.length) out.set(run.id, new Set(fits));
  }
  return out;
}

/**
 * What a run in the other half of the day loses, in the choice alone (`score` and the threshold stay): more than the place in
 * the day gives, less than a length that is clearly the other workout's, so two workouts run in the other order stay right.
 */
const OTHER_HALF = 25;

function pairScore(
  activity: MatchableActivity,
  workout: ParsedWorkout,
  activityOrder: number,
  place: number,
): ActivityPartMatch | null {
  if (!workout.workoutKey) return null;
  // Linear, not circular: the caller has already narrowed the activities to this
  // plan's Sun→Sat week, so a Sunday workout run on Saturday is six days late,
  // not one day early.
  // Positive: the run came BEFORE the session's day (tomorrow's workout today).
  const shift = workout.dayOfWeek - activityLocalDay(activity.start_time);
  if (shift > MAX_EARLY_DAYS || -shift > MAX_LATE_DAYS) return null;
  const dayDelta = Math.abs(shift);

  const actual = activity.distance || null;
  const expected = workout.expectedDistanceM || null;
  const tolerance = workout.distanceToleranceM || (expected ? Math.max(150, expected * 0.08) : null);
  const difference = actual != null && expected != null ? Math.abs(actual - expected) : null;
  if (
    difference != null &&
    tolerance != null &&
    difference > Math.max(tolerance * 3, 1200)
  ) {
    return null;
  }

  let score = dayDelta === 0 ? SAME_DAY_SCORE : dayDelta === 1 ? DAY_SHIFT_SCORE : EARLY_BY_TWO_SCORE;
  if (difference != null && tolerance != null) {
    score += Math.max(0, 50 * (1 - difference / Math.max(tolerance * 2, 1)));
  } else {
    score += 15;
  }

  // Which run of the day fits the session (Ofer, 2026-10-21: "easy, then the workout, then
  // easy — find the run that fits the plan"). The order within the day decides only when
  // the distance can't: with a distance on both sides it is a tiebreak, else the old weight.
  const partIndex = workout.partIndex || 1;
  const orderGap = Math.abs(activityOrder - place);
  // Same 15 for the run in the session's place, as before; being the day's 2nd or 3rd run
  // costs 2 a step when the distance speaks, 8 when it doesn't.
  score += difference != null ? Math.max(0, 15 - orderGap * 2) : Math.max(0, 15 - orderGap * 8);
  // A run with repeats on the watch ("10 × 1600") is the quality session's, not an easy
  // one's. Repeats, not just "started from a watch workout": a saved easy workout has a
  // workout id too (Shahar's Thursday 13.8 km, 2026-10-15, lost his easy session to that).
  const structured = !!activity.workout_title;
  const kind = workoutKind(workout);
  if (structured && kind === 'quality') score += 12;
  if (structured && kind === 'easy') score -= 10;

  const haystack = (activity.activity_name || '').toLowerCase();
  const matchedNameTokens = (workout.activityNameTokens || []).filter(
    (token) => token.length >= 2 && haystack.includes(token.toLowerCase()),
  );
  score += Math.min(10, matchedNameTokens.length * 5);

  return {
    activityId: activity.id,
    workoutKey: workout.workoutKey,
    score: Math.round(Math.min(100, score) * 100) / 100,
    evidence: {
      activityDistanceM: actual,
      expectedDistanceM: expected,
      distanceDifferenceM: difference,
      distanceToleranceM: tolerance ? Math.round(tolerance) : null,
      activityOrder,
      partIndex,
      matchedNameTokens,
      dayDelta,
      plannedDayOfWeek: workout.dayOfWeek,
    },
  };
}

/**
 * Greedy one-to-one assignment, in two passes.
 *
 * First every run against its own day's sessions. Then, at a penalty, the day either side —
 * but only for a run whose own day was not done: no session of that day went to another
 * run, here or already (`doneDays`: the days a watch workout or a coach already matched).
 * A day shift exists for the workout moved to the next day; an EXTRA run on a day whose
 * plan was run is not a moved workout. Ofer's evening 7 km on 2026-10-20, after the
 * morning's 10 × 1600, took Monday's optional evening session one day back and was
 * judged as having missed it. Extra runs meet only that day's extra sessions; with none,
 * they stay off the plan.
 * Existing manual matches should be removed from both input arrays by the caller. `week`: every workout of the plan, those too:
 * a session's place in its day is told by them, for a day can hold the parts 1 and 3. Without it the part number is its place.
 * `byHour` (`match_by_hour`): on a day of a morning and an evening workout the hour of the run speaks too.
 */
export function matchActivityParts(
  activities: MatchableActivity[],
  workouts: ParsedWorkout[],
  minimumScore = 45,
  opts: { doneDays?: Iterable<number>; week?: readonly ParsedWorkout[]; byHour?: boolean } = {},
): ActivityPartMatch[] {
  const orderedActivities = [...activities].sort((a, b) =>
    a.start_time.localeCompare(b.start_time),
  );
  const orderedWorkouts = [...workouts].sort(byPlace);
  const orderWithinDay = new Map<string, number>();
  for (let day = 0; day <= 6; day++) {
    orderedActivities
      .filter((activity) => activityLocalDay(activity.start_time) === day)
      .forEach((activity, index) => orderWithinDay.set(activity.id, index + 1));
  }
  const pairs = orderedActivities.flatMap((activity) =>
    orderedWorkouts
      .map((workout) => pairScore(activity, workout, orderWithinDay.get(activity.id) || 1, placeOf(workout, opts.week)))
      .filter((pair): pair is ActivityPartMatch => Boolean(pair)),
  );
  const halves = opts.byHour ? halvesOf(opts.week ?? workouts) : null;
  const halfOf = new Map(halves?.size ? orderedActivities.map((a) => [a.id, halfOfRun(a.start_time)]) : []);
  const wholes = halves?.size ? wholeHalves(orderedActivities, opts.week ?? workouts, halves) : null;
  // In the middle of the day, and the other half has a workout of that length too: nobody knows which, so neither.
  const unclear = new Set(pairs.filter((p) => {
    const whole = wholes?.get(p.activityId), half = halves?.get(p.workoutKey);
    return p.evidence.dayDelta === 0 && p.score >= minimumScore && !!whole && !!half && !halfOf.get(p.activityId) && (whole.size > 1 || !whole.has(half));
  }).map((p) => p.activityId));
  const rank = (pair: ActivityPartMatch) => {
    const planned = pair.evidence.dayDelta === 0 ? halves?.get(pair.workoutKey) : undefined;
    const ran = halfOf.get(pair.activityId);
    return pair.score - (planned && ran && ran !== planned ? OTHER_HALF : 0);
  };
  pairs.sort((a, b) => rank(b) - rank(a));

  const dayOf = new Map(orderedActivities.map((a) => [a.id, activityLocalDay(a.start_time)]));
  const done = new Set<number>(opts.doneDays ?? []);
  const usedActivities = new Set<string>();
  const usedWorkouts = new Set<string>();
  const matches: ActivityPartMatch[] = [];
  const take = (pair: ActivityPartMatch) => {
    usedActivities.add(pair.activityId);
    usedWorkouts.add(pair.workoutKey);
    matches.push(pair);
  };
  for (const pair of pairs) {
    if (pair.evidence.dayDelta !== 0 || pair.score < minimumScore) continue;
    // As long as all the parts of one half together: never the other half's workout, by its length alone.
    const whole = wholes?.get(pair.activityId), half = halves?.get(pair.workoutKey);
    if (unclear.has(pair.activityId) || (whole && half && !whole.has(half))) continue;
    if (usedActivities.has(pair.activityId) || usedWorkouts.has(pair.workoutKey)) continue;
    take(pair);
    done.add(pair.evidence.plannedDayOfWeek);
  }
  for (const pair of pairs) {
    if (pair.evidence.dayDelta === 0 || pair.score < minimumScore) continue;
    if (usedActivities.has(pair.activityId) || usedWorkouts.has(pair.workoutKey)) continue;
    if (done.has(dayOf.get(pair.activityId)!)) continue;
    if (wholes?.has(pair.activityId)) continue;   // it was that day's session, not another day's
    take(pair);
  }
  return matches.sort((a, b) => a.evidence.activityOrder - b.evidence.activityOrder);
}
