/**
 * Plan vs. Execution — the verdict on ONE run.
 *
 * Pure: no DB, no request, no React. `resolve.ts` feeds it plain objects and the
 * UI reads the result, so the same numbers reach a feed ring, a detail screen and
 * a push notification without three implementations drifting apart.
 *
 * It does not measure anything itself. Distance/duration/pace come from
 * `lib/academy/adherence.ts` and the per-rep verdicts from
 * `lib/academy/segments.ts` — both already in production for the academy
 * compliance screens. This module adds the two things those two don't answer:
 *
 *  1. DIRECTION. `adherence.ts` scores the SIZE of a deviation, not its sign, so
 *     a runner who ran every rep too fast and one who ran every rep too slow come
 *     out with the same number. Those are opposite coaching conversations, so the
 *     direction is a first-class field here and it — not the percentage — is what
 *     the UI leads with.
 *  2. ONE PERCENTAGE. `adherence.ts` scores the FRACTION of metrics that landed
 *     on target, which on a structured session is usually distance alone, i.e.
 *     0% or 100%. That is a pass/fail, and the ring is meant to read as accuracy.
 *     See `closeness` below.
 *
 * Units, as everywhere else in this app: distance METERS, duration SECONDS, pace
 * SECONDS PER KM (smaller = faster).
 */

import type {
  AdherenceTolerances,
  MetricStatus,
  PaceStatus,
  WorkoutAdherence,
} from '@/lib/academy/adherence';
import { DEFAULT_TOLERANCES } from '@/lib/academy/adherence';
import type { EffortReport, SegmentReport } from '@/lib/academy/segments';
import { RANGE_SLACK } from '@/lib/plans/plan-range';
import type { MainPart } from './main-parts';
import type { TogetherFacts } from './pieces';

/**
 * Which way the run missed — the headline.
 *
 * `mixed` is its own verdict rather than an average of the two: a session with
 * two reps far too fast and two far too slow is the single most useful thing a
 * coach can be told about pacing, and averaging the signs hides it completely.
 */
export type ExecutionDirection =
  | 'on_target'
  /**
   * The work is missing, not mis-paced: reps the plan asked for that are not in
   * the run. Its own direction because none of the others can say it — a session
   * a set short, run at exactly the pace asked for and inside a wide distance
   * band, has nothing wrong with any number except the count.
   */
  | 'incomplete'
  | 'too_fast'
  | 'too_slow'
  | 'mixed'
  | 'too_long'
  | 'too_short'
  | 'unknown';

export type ExecutionMetricKey = 'distance' | 'duration' | 'pace';

/**
 * Why a metric couldn't be graded. Shown to the athlete verbatim (as copy) —
 * a grey "not measured" with no reason reads as a bug, and every one of these
 * has a real reason that the engine already knows.
 */
export type ExecutionUnknownReason =
  /** The run itself has no such number. */
  | 'no_data'
  /**
   * The plan never asked for this metric. Distinct from `no_data`, which blames
   * the watch: an easy run with no prescribed pace has a perfectly good actual
   * pace sitting in the same row, so "the watch didn't record it" is a visible
   * lie.
   */
  | 'no_plan_value'
  /** The plan never stated a time, so the "planned" duration is our own guess. */
  | 'estimated_plan'
  /** A structured session's whole-run average pace answers nothing — see reps. */
  | 'structured_session';

export interface ExecutionMetric {
  key: ExecutionMetricKey;
  status: MetricStatus | PaceStatus;
  actual: number | null;
  plannedMin: number | null;
  plannedMax: number | null;
  /** 0..1, null when this metric wasn't graded. */
  closeness: number | null;
  /** Signed distance outside the tolerated band, in the metric's own unit. */
  deviation: number | null;
  reason: ExecutionUnknownReason | null;
  /**
   * Duration only (2026-11-23, additive): the planned time as a RANGE in seconds, so
   * an easy run asked for as a distance band at a pace band can show "1:33–1:39".
   * plannedMin/plannedMax stay the single point the score is graded against. Derived
   * as distance band × pace band when both were prescribed, else the point itself.
   * Absent when the plan stated no time and none can be derived.
   */
  planned?: { min: number; max: number };
  /**
   * Distance and duration, additive (item 134): plannedMin/plannedMax are the range the coach wrote
   * ("8–13 ק״מ", "40–60 דק׳"), so `status` is by its two ends. Absent for one number or our own estimate.
   */
  written?: true;
}

/** One ingredient of the score, with the weight it carried (weights sum to 1). */
export interface ExecutionScorePart {
  key: 'reps' | 'distance' | 'duration' | 'pace';
  weight: number;
  score: number;
}

/**
 * Which stretch of the run the pace row is about.
 *
 * The pace row's `actual` is NOT the run's average — on "2 km easy, 20 km at 4:25,
 * 8 strides" the average is none of the three numbers the coach wrote. It is the
 * pace over one named part of the session (see `dominantBlock` /
 * `dominantWatchStep`), and a number over an unnamed stretch is a number the
 * athlete can't check, so whoever grades pace hands this along with it.
 */
export interface ExecutionPaceScope {
  /** The step or block, in the plan's own words: "20 ק״מ 4:25" / "Warmup". */
  label: string;
  /** Where it was found on the distance axis. Null when the source can't say —
   *  a watch step reports a step, and eight strides have no single from/to. */
  fromM: number | null;
  toM: number | null;
  plannedLengthM: number | null;
  /** How much of it actually happened. Only differs from `plannedLengthM` on a
   *  `truncated` scope, and that difference is the sentence the athlete needs:
   *  "4:35 over the 13 of 20 km you ran of it". */
  ranLengthM: number | null;
  /** The run ended before the step did: the pace is over the part that happened. */
  truncated: boolean;
  /** How precisely a searched window could be placed. Null for a watch step,
   *  which isn't a search. */
  resolutionM: number | null;
  /** `watch` = the device said so; the others are inferred from a trace. */
  source: 'watch' | 'stream' | 'laps';
}

export interface ExecutionRep {
  index: number;
  /** English label from segments.ts, e.g. "Interval 2km" / "Rest". */
  label: string;
  type: string;
  plannedPaceMin: number | null;
  plannedPaceMax: number | null;
  actualPace: number | null;
  actualDistanceM: number | null;
  status: PaceStatus;
  graded: boolean;
  /** Signed s/km outside the tolerated band; 0 when in band, null when ungraded. */
  deviation: number | null;
}

export interface ExecutionRepCounts {
  onTarget: number;
  faster: number;
  slower: number;
  unknown: number;
}

/** Where the percentage came from, so the UI can show its own arithmetic. */
export type ExecutionBasis =
  | 'reps_and_metrics'
  | 'reps'
  | 'metrics'
  | 'efforts_and_metrics'
  | 'efforts';

/**
 * The reps found in the run when the laps could not be aligned step by step.
 *
 * Over the VERIFIABLE requirements only, straight off `findPlannedEfforts`:
 * `needed` reps asked for, `attempted` reps run at all, `found` reps run inside
 * the pace band. See `effortPart` in `buildVerdict` for why the score reads
 * `found`.
 */
export interface ExecutionEffortCounts {
  needed: number;
  attempted: number;
  found: number;
}

export interface ExecutionVerdict extends TogetherFacts {
  activityId: string;
  athleteId: string;
  /**
   * `unplanned` is a real answer, not a failure: a run nobody planned is not a
   * 0%. The academy compliance screens dropped these entirely, which is how an
   * athlete's own extra easy run could look like a missed workout.
   */
  status: 'graded' | 'ungraded' | 'unplanned';
  /** 0..100, integer. Null unless status === 'graded'. */
  score: number | null;
  direction: ExecutionDirection;
  /** Mean signed s/km outside the target band across the paces that were graded. */
  paceDeviationSec: number | null;
  workoutName: string | null;
  /** The coach's work band (sec/km) — what to SHOW, even when it wasn't graded. */
  paceBandMin: number | null;
  paceBandMax: number | null;
  /** Set when the pace row describes one part of the run rather than all of it. */
  paceScope: ExecutionPaceScope | null;
  /** The run's average pace, when the pace row above isn't it. */
  wholeRunPace: number | null;
  /**
   * The pack (1-3) whose paces this run was graded against, and why that one —
   * see `plan-execution/ran-lane.ts`. Absent from callers that don't resolve it.
   */
  matchedLane?: 1 | 2 | 3;
  laneSource?: 'manual' | 'attendance' | 'watch' | 'assigned';
  metrics: ExecutionMetric[];
  reps: ExecutionRep[];
  repsAligned: boolean;
  /** Why there are no per-rep verdicts (straight from matchLapsToSteps). */
  repsReason: string | null;
  repCounts: ExecutionRepCounts;
  /** Set when the reps were counted by searching for them — see `ExecutionEffortCounts`. */
  effortCounts: ExecutionEffortCounts | null;
  toleranceSec: number;
  basis: ExecutionBasis | null;
  /**
   * Set when `direction` is `incomplete` on a plan with no repeat block: the counts
   * are the session's parts, not reps, so the words must say "parts". Wording only —
   * the direction value and the score are exactly what they were.
   */
  partsNotReps?: boolean;
  /**
   * The score's own arithmetic (2026-11-23, additive): each ingredient, its weight
   * (summing to 1) and its 0..100 sub-score. Only on a graded verdict.
   */
  parts?: ExecutionScorePart[];
  /** Set when the pace's share of the score is over several main parts (row 115): each one, in the plan's order. */
  mainParts?: MainPart[];
}

/**
 * How far outside the tolerance a value has to land before it scores zero,
 * expressed in tolerances. At 3: a rep 15 s/km outside a ±5 s/km band scores 0,
 * a rep 5 s/km outside scores 0.67.
 *
 * The number is a judgement call, so it's one named constant rather than an
 * expression buried in a formula: a session at triple the tolerance is not
 * "nearly right", and anything past that is equally not-the-workout.
 */
export const ZERO_AT_TOLERANCE_MULTIPLE = 3;

/**
 * 1 when inside the tolerated band, decaying linearly to 0 at
 * ZERO_AT_TOLERANCE_MULTIPLE tolerances outside it.
 *
 * This is the whole reason the ring can say 62% instead of "1 of 3 metrics".
 * `assessWorkout`'s own score counts metrics that landed on target, which on a
 * structured session is distance alone — one binary bit rendered as a
 * percentage. Accuracy is a distance, so it's measured as one.
 */
export function closeness(outside: number, tolerance: number): number {
  if (!(outside > 0)) return 1;
  if (!(tolerance > 0)) return 0;
  return Math.max(0, 1 - outside / (tolerance * ZERO_AT_TOLERANCE_MULTIPLE));
}

/**
 * Signed s/km OUTSIDE the tolerated pace band: negative = faster than asked,
 * positive = slower, 0 = in band. Mirrors `assessPace`'s bounds exactly, so a
 * status of 'on_target' always comes with a deviation of 0.
 */
export function paceDeviation(
  actual: number | null,
  min: number | null | undefined,
  max: number | null | undefined,
  toleranceSec: number,
): number | null {
  if (actual == null || min == null || max == null) return null;
  const lower = min - toleranceSec;
  const upper = max + toleranceSec;
  if (actual < lower) return actual - lower;
  if (actual > upper) return actual - upper;
  return 0;
}

/**
 * The same, for a ±fraction band (distance, duration). Returns the tolerance in
 * absolute units too, because `closeness` needs it and it depends on the band.
 *
 * `written`: the coach's own range, measured from its ends (lib/plans/plan-range); the
 * tolerance then only says how fast the score falls outside it.
 */
export function rangeDeviation(
  actual: number | null,
  min: number,
  max: number,
  toleranceFraction: number,
  written = false,
): { deviation: number; tolerance: number } | null {
  if (actual == null || !(max > 0)) return null;
  const slack = written ? RANGE_SLACK : toleranceFraction;
  const lower = min * (1 - slack);
  const upper = max * (1 + slack);
  if (actual < lower) return { deviation: actual - lower, tolerance: Math.max(min * toleranceFraction, 1) };
  if (actual > upper) return { deviation: actual - upper, tolerance: Math.max(max * toleranceFraction, 1) };
  return { deviation: 0, tolerance: Math.max(min * toleranceFraction, 1) };
}

/**
 * Signed distance outside the PLAN's own band, in the metric's unit.
 *
 * Not the same number as `deviation`, and the difference is the difference
 * between a score and a sentence. `deviation` measures from the TOLERATED edge,
 * because that is where closeness starts decaying — 15.0 km against a 23 km plan
 * is 4.5 km outside the ±15% band. But the athlete is told "the distance was
 * {km} km shorter than planned", and the plan said 23: they were 8.0 km short,
 * and 4.5 is a number that appears nowhere in their run or their plan.
 *
 * So the copy asks this, the ring asks `deviation`, and neither has to lie.
 */
export function planGap(metric: ExecutionMetric): number | null {
  const { actual, plannedMin, plannedMax } = metric;
  if (actual == null || plannedMin == null || plannedMax == null) return null;
  if (actual < plannedMin) return actual - plannedMin;
  if (actual > plannedMax) return actual - plannedMax;
  return 0;
}

/** Weight on the per-rep verdicts when a session has both reps and metrics. */
export const REPS_WEIGHT = 0.7;

const EMPTY_COUNTS: ExecutionRepCounts = { onTarget: 0, faster: 0, slower: 0, unknown: 0 };

function mean(values: number[]): number | null {
  if (!values.length) return null;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

/**
 * Why the pace row is grey on a session that clearly HAS a pace target.
 *
 * `assessWorkout` compares a whole-run average against `gradedPace*`, which
 * `computeGradedPaceBand` only sets for a run where one band covers ~all of it.
 * So a work band with no graded band means "structured session", which is not a
 * missing measurement — it's the same question, answered per rep instead.
 */
function paceUnknownReason(adherence: WorkoutAdherence): ExecutionUnknownReason {
  // Checked before the watch is blamed: on an easy run the plan simply never
  // prescribed a pace, and the row still shows the pace that WAS recorded.
  if (adherence.pace.plannedMin == null) return 'no_plan_value';
  if (adherence.pace.actual == null) return 'no_data';
  if (adherence.pace.comparedMin == null) return 'structured_session';
  return 'no_data';
}

function buildMetrics(
  adherence: WorkoutAdherence,
  tolerances: AdherenceTolerances,
): ExecutionMetric[] {
  const distanceRange = adherence.distance.status === 'unknown'
    ? null
    : rangeDeviation(
      adherence.distance.actual,
      adherence.distance.plannedMin,
      adherence.distance.plannedMax,
      tolerances.distance,
      !!adherence.distance.written,
    );

  const durationRange = adherence.duration.status === 'unknown'
    ? null
    : rangeDeviation(
      adherence.duration.actual,
      adherence.duration.graded?.min ?? adherence.duration.planned,
      adherence.duration.graded?.max ?? adherence.duration.plannedMax ?? adherence.duration.planned,
      tolerances.duration,
      !!adherence.duration.written,
    );

  const paceDev = adherence.pace.status === 'unknown'
    ? null
    : paceDeviation(
      adherence.pace.actual,
      adherence.pace.comparedMin,
      adherence.pace.comparedMax,
      tolerances.paceSec,
    );

  return [
    {
      key: 'distance',
      status: adherence.distance.status,
      actual: adherence.distance.actual,
      plannedMin: adherence.distance.plannedMin || null,
      plannedMax: adherence.distance.plannedMax || null,
      closeness: distanceRange ? closeness(Math.abs(distanceRange.deviation), distanceRange.tolerance) : null,
      deviation: distanceRange ? Math.round(distanceRange.deviation) : null,
      reason: adherence.distance.status !== 'unknown'
        ? null
        : adherence.distance.plannedMin > 0 ? 'no_data' : 'no_plan_value',
      ...(adherence.distance.written ? { written: true as const } : {}),
    },
    {
      key: 'duration',
      status: adherence.duration.status,
      actual: adherence.duration.actual,
      plannedMin: adherence.duration.planned || null,
      plannedMax: (adherence.duration.plannedMax ?? adherence.duration.planned) || null,
      closeness: durationRange ? closeness(Math.abs(durationRange.deviation), durationRange.tolerance) : null,
      deviation: durationRange ? Math.round(durationRange.deviation) : null,
      reason: adherence.duration.status !== 'unknown'
        ? null
        : adherence.duration.estimated ? 'estimated_plan' : 'no_data',
      ...(adherence.duration.written ? { written: true as const } : {}),
      ...plannedDurationRange(adherence),
    },
    {
      key: 'pace',
      status: adherence.pace.status,
      actual: adherence.pace.actual,
      // The WORK band, not the band `status` was judged against — the athlete
      // was told "3:20-3:30", so that is what the row shows even when the
      // whole-run average couldn't fairly be compared to it.
      plannedMin: adherence.pace.plannedMin,
      plannedMax: adherence.pace.plannedMax,
      closeness: paceDev == null ? null : closeness(Math.abs(paceDev), tolerances.paceSec),
      deviation: paceDev == null ? null : Math.round(paceDev),
      reason: adherence.pace.status === 'unknown' ? paceUnknownReason(adherence) : null,
    },
  ];
}

/** See `ExecutionMetric.planned`. */
function plannedDurationRange(adherence: WorkoutAdherence): { planned?: { min: number; max: number } } {
  const { plannedMin: dMin, plannedMax: dMax } = adherence.distance;
  const { plannedMin: pMin, plannedMax: pMax } = adherence.pace;
  if (dMin > 0 && dMax > 0 && pMin != null && pMax != null && pMin > 0 && pMax > 0) {
    return { planned: { min: Math.round((dMin / 1000) * Math.min(pMin, pMax)), max: Math.round((dMax / 1000) * Math.max(pMin, pMax)) } };
  }
  const point = adherence.duration.planned;
  return point > 0 ? { planned: { min: point, max: adherence.duration.plannedMax ?? point } } : {};
}

function buildReps(report: SegmentReport | null, toleranceSec: number): ExecutionRep[] {
  if (!report) return [];
  return report.segments.map((segment) => ({
    index: segment.index,
    label: segment.label,
    type: segment.type,
    plannedPaceMin: segment.plannedPaceMin,
    plannedPaceMax: segment.plannedPaceMax,
    actualPace: segment.actualPace,
    actualDistanceM: segment.actualDistanceM,
    status: segment.status,
    graded: segment.graded,
    deviation: segment.status === 'unknown'
      ? null
      : paceDeviation(segment.actualPace, segment.plannedPaceMin, segment.plannedPaceMax, toleranceSec),
  }));
}

function countReps(reps: ExecutionRep[]): ExecutionRepCounts {
  const counts = { ...EMPTY_COUNTS };
  for (const rep of reps) {
    if (!rep.graded) continue;
    if (rep.status === 'on_target') counts.onTarget++;
    else if (rep.status === 'faster') counts.faster++;
    else if (rep.status === 'slower') counts.slower++;
    else counts.unknown++;
  }
  return counts;
}

/**
 * Direction from a list of signed deviations, where 0 means "in band".
 *
 * All-zero is `on_target`; every non-zero the same way is that way; both ways is
 * `mixed`. Deliberately NOT "the sign of the mean": on the 4×2000 that decided
 * this design, four reps all ~13 s/km fast average out to a deviation that sits
 * inside the tolerance, so a mean-based reading calls a session where not one rep
 * was in band "on target".
 */
export function directionFromDeviations(deviations: number[]): ExecutionDirection | null {
  if (!deviations.length) return null;
  const missed = deviations.filter((d) => d !== 0);
  if (!missed.length) return 'on_target';
  if (missed.every((d) => d < 0)) return 'too_fast';
  if (missed.every((d) => d > 0)) return 'too_slow';
  return 'mixed';
}

export interface VerdictInput {
  activityId: string;
  athleteId: string;
  /**
   * Null when no planned workout was matched to this run.
   *
   * `adherence.pace` may have been REPLACED by the caller with a block's or a watch
   * step's answer before it got here — that is the intended way in, because it is
   * `comparedMin`/`comparedMax` that decide whether pace is gradeable at all (see
   * `paceUnknownReason`), and only the caller has the laps and the trace needed to
   * fill them on a structured session. When it does that, it passes `paceScope` and
   * `wholeRunPace` below so the row can say what it is about.
   */
  adherence: WorkoutAdherence | null;
  /** Null when the run has no stored laps, or they didn't line up with the plan. */
  segments: SegmentReport | null;
  /**
   * `findPlannedEfforts(...)` on the same laps — the order-free rep count, used
   * when `segments` could not be aligned. Null for a caller with no laps.
   */
  efforts?: EffortReport | null;
  tolerances?: AdherenceTolerances;
  workoutName?: string | null;
  /** See `ExecutionPaceScope`. Omit when `adherence.pace` is the whole-run average. */
  paceScope?: ExecutionPaceScope | null;
  wholeRunPace?: number | null;
  /** See `ExecutionVerdict.matchedLane`. */
  matchedLane?: 1 | 2 | 3;
  laneSource?: ExecutionVerdict['laneSource'];
  /** Every main part whose pace was read (./main-parts.ts), for the pace's share of the score. Absent or null = the pace row alone. */
  mainParts?: MainPart[] | null;
}

/**
 * The pace metric's closeness over all the main parts, each by its length (row 115). The row's own words and numbers stay
 * the longest part's. Returns how far off each part was, or none where there is one part or the pace has no score.
 */
function scoreMainParts(metrics: ExecutionMetric[], parts: MainPart[] | null | undefined, toleranceSec: number): number[] {
  const pace = metrics.find((metric) => metric.key === 'pace');
  if (!parts || parts.length < 2 || pace?.closeness == null) return [];
  const off = parts.map((p) => paceDeviation(p.actual, p.plannedMin, p.plannedMax, toleranceSec) ?? 0);
  const total = parts.reduce((sum, p) => sum + p.lengthM, 0);
  pace.closeness = parts.reduce((sum, p, i) => sum + p.lengthM * closeness(Math.abs(off[i]), toleranceSec), 0) / total;
  return off;
}

export function buildVerdict(given: VerdictInput): ExecutionVerdict {
  // A session in km run with no distance (adherence `noDistance`): its laps have none either, so "0 of 6 reps" or a
  // pace found elsewhere would be a percent of something nobody measured. Reps in metres inside a session judged by
  // its minutes: the same.
  const input: VerdictInput = given.adherence && (given.adherence.noDistance || (given.adherence.byMinutes && given.adherence.metreSteps))
    ? { ...given, segments: null, efforts: null, paceScope: null, wholeRunPace: null, adherence: { ...given.adherence, pace: { ...given.adherence.pace, status: 'unknown' } } }
    : given;
  const tolerances = input.tolerances ?? DEFAULT_TOLERANCES;
  const { activityId, athleteId, adherence } = input;

  const base = {
    activityId,
    athleteId,
    toleranceSec: tolerances.paceSec,
    ...(input.matchedLane ? { matchedLane: input.matchedLane, laneSource: input.laneSource ?? 'assigned' } : {}),
  };

  if (!adherence || !adherence.completed) {
    return {
      ...base,
      status: 'unplanned',
      score: null,
      direction: 'unknown',
      paceDeviationSec: null,
      workoutName: input.workoutName ?? adherence?.name ?? null,
      paceBandMin: null,
      paceBandMax: null,
      paceScope: null,
      wholeRunPace: null,
      metrics: [],
      reps: [],
      repsAligned: false,
      repsReason: null,
      repCounts: { ...EMPTY_COUNTS },
      effortCounts: null,
      basis: null,
    };
  }

  const metrics = buildMetrics(adherence, tolerances);
  const partDeviations = scoreMainParts(metrics, input.mainParts, tolerances.paceSec);
  const reps = buildReps(input.segments, tolerances.paceSec);
  const repCounts = countReps(reps);

  const repCloseness = reps
    .filter((rep) => rep.graded && rep.deviation != null)
    .map((rep) => closeness(Math.abs(rep.deviation as number), tolerances.paceSec));
  const metricCloseness = metrics
    .map((metric) => metric.closeness)
    .filter((value): value is number => value != null);

  const paceMetric = metrics.find((metric) => metric.key === 'pace');

  /**
   * A structured session whose reps could not be read is UNGRADED, not a 94%.
   *
   * The plan's entire content was per-rep paces. When none of them can be
   * checked, the only metric left is usually distance — and anyone who finished
   * the session covered the distance. Scoring that produced this feature's worst
   * possible output: a confident high accuracy for a session run at completely
   * the wrong pace, in the ring AND in the push notification.
   *
   * `structured_session` is precisely the signal for it: `adherence.ts` sets it
   * when a pace band was prescribed but no band covers enough of the run to grade
   * the average against, i.e. "this is an interval session, look at the reps".
   * With no reps to look at, the honest answer is no number.
   */
  /**
   * The reps, counted by searching for them, when they could not be aligned.
   *
   * This is what made a session with a set missing score 97%. `matchLapsToSteps`
   * needs one lap per planned step, and a real run rarely has that — 54 laps
   * against 50 planned steps was one athlete's Tuesday — so `repCloseness` was
   * empty and the score fell back to the whole-run metrics: distance, inside a
   * plan band 15 km wide, plus one dominant step's pace. Both were fine. The
   * reps were not: 15 of 19 at target, five of eight on the 500s. The coach's
   * compliance table said exactly that, off `findPlannedEfforts`, on the same
   * laps, while the athlete's ring said 97% — the one thing this module exists
   * to prevent.
   *
   * `found / needed` rather than a closeness: the search knows which reps landed
   * in the band, not how far outside the rest were, and a fraction of the work
   * done right is the honest reading of what it does know. It is only ever a
   * FALLBACK — a positional match is per-rep evidence and stays preferred — and
   * only over `verifiable` requirements, so an athlete whose watch recorded plain
   * 1 km auto-laps is still scored exactly as before rather than marked down for
   * reps his laps could never show.
   */
  const efforts = input.efforts ?? null;
  const effortPart = repCloseness.length === 0
    && efforts
    && efforts.verdict !== 'unverifiable'
    && efforts.neededTotal > 0
    ? Math.min(1, efforts.foundTotal / efforts.neededTotal)
    : null;

  const paceWasPrescribedButUnchecked =
    paceMetric?.reason === 'structured_session'
    && repCloseness.length === 0
    && effortPart == null;

  const repPart = mean(repCloseness) ?? effortPart;
  const fromEfforts = repCloseness.length === 0 && effortPart != null;
  const metricPart = mean(metricCloseness);
  const score01 = paceWasPrescribedButUnchecked
    ? null
    : repPart != null && metricPart != null
      ? REPS_WEIGHT * repPart + (1 - REPS_WEIGHT) * metricPart
      : repPart ?? metricPart;
  const basis: ExecutionBasis | null = score01 == null
    ? null
    : repPart != null && metricPart != null
      ? fromEfforts ? 'efforts_and_metrics' : 'reps_and_metrics'
      : repPart != null ? (fromEfforts ? 'efforts' : 'reps') : metricPart != null ? 'metrics' : null;

  // The same weights `score01` used, spelled out per ingredient.
  const gradedMetrics = metrics.filter((metric) => metric.closeness != null);
  const metricShare = repPart != null ? 1 - REPS_WEIGHT : 1;
  const parts: ExecutionScorePart[] | undefined = score01 == null
    ? undefined
    : [
      ...(repPart != null ? [{ key: 'reps' as const, weight: metricPart != null ? REPS_WEIGHT : 1, score: Math.round(repPart * 100) }] : []),
      ...(metricPart != null
        ? gradedMetrics.map((metric) => ({ key: metric.key, weight: metricShare / gradedMetrics.length, score: Math.round((metric.closeness as number) * 100) }))
        : []),
    ];

  // Direction reads the reps when there are any — that IS the session. Only a
  // run with no per-rep verdicts falls back to its whole-run average pace, and
  // only a run with neither falls back to distance (ran long / ran short).
  const repDeviations = reps
    .filter((rep) => rep.graded && rep.deviation != null)
    .map((rep) => rep.deviation as number);
  // Same order of preference for the direction as for the score: the aligned
  // reps, else the reps the search found, else the whole-run average. Without the
  // middle one a session scored off `efforts` came out "executed as planned" —
  // green, on a run whose reps the score had just marked down — because the
  // dominant step's pace was the only deviation left to read.
  const effortDeviations = fromEfforts
    ? (efforts?.requirements ?? [])
      .filter((requirement) => requirement.verifiable)
      .flatMap((requirement) => requirement.paces
        .map((pace) => paceDeviation(pace, requirement.paceMin, requirement.paceMax, tolerances.paceSec))
        .filter((deviation): deviation is number => deviation != null))
    : [];
  const paceDeviations = repDeviations.length
    ? repDeviations
    : effortDeviations.length
      ? effortDeviations
      : partDeviations.length ? partDeviations
        : paceMetric?.deviation != null ? [paceMetric.deviation] : [];

  let direction = directionFromDeviations(paceDeviations);
  const distanceMetric = metrics.find((metric) => metric.key === 'distance');

  // Pace tells the direction, because on a paced session the pace IS the content:
  // four reps run too fast is "too fast" even if the totals landed on the nose.
  //
  // But pace on target does not by itself earn "as planned". Fourteen kilometres
  // of a ten-kilometre session, run at exactly the pace asked for, is not the
  // session — and a green ring over a score in the seventies reads as a bug in the
  // score rather than as the honest thing it is. Only a run that held the pace AND
  // stayed in the distance band gets the word.
  if (direction === 'on_target'
    && distanceMetric?.deviation != null && distanceMetric.deviation !== 0) {
    direction = distanceMetric.deviation > 0 ? 'too_long' : 'too_short';
  }

  // Reps that are simply absent outrank every pace verdict, including "as
  // planned". This is the report the whole `efforts` fold answers: "Garmin gave
  // me 97% on today's session / needs checking, I was a set short today". The
  // reps he DID run were on pace, so nothing else here can say what was wrong.
  if (fromEfforts
    && efforts != null
    && efforts.foundTotal < efforts.neededTotal
    && (!direction || direction === 'on_target')) {
    direction = 'incomplete';
  }

  if (!direction) {
    const distance = distanceMetric;
    if (distance?.deviation != null) {
      if (distance.deviation !== 0) {
        direction = distance.deviation > 0 ? 'too_long' : 'too_short';
      } else if (!paceWasPrescribedButUnchecked) {
        // Running long or short is worth saying either way. "Executed as
        // planned", though, is only earned when the distance was the whole plan —
        // saying it about an interval session whose paces we never read claims
        // the workout went right because the athlete covered the ground.
        direction = 'on_target';
      }
    }
  }

  return {
    ...base,
    status: score01 == null ? 'ungraded' : 'graded',
    score: score01 == null ? null : Math.round(score01 * 100),
    direction: direction ?? 'unknown',
    paceDeviationSec: paceDeviations.length ? Math.round(mean(paceDeviations) as number) : null,
    workoutName: input.workoutName ?? adherence.name ?? null,
    paceBandMin: adherence.pace.plannedMin,
    paceBandMax: adherence.pace.plannedMax,
    paceScope: input.paceScope ?? null,
    // Only when it differs from the pace row, so a caller reading `wholeRunPace`
    // doesn't have to compare two numbers to find out whether it's the same one —
    // and so the card never prints "whole run 4:35" under an actual of 4:35.
    wholeRunPace: input.paceScope != null
      && input.wholeRunPace != null
      && input.wholeRunPace !== paceMetric?.actual
      ? input.wholeRunPace
      : null,
    metrics,
    reps,
    repsAligned: input.segments?.aligned ?? false,
    repsReason: input.segments?.reason ?? null,
    repCounts,
    effortCounts: fromEfforts && efforts
      ? { needed: efforts.neededTotal, attempted: efforts.attemptedTotal, found: efforts.foundTotal }
      : null,
    basis,
    ...(direction === 'incomplete' && efforts?.repeatPlan === false ? { partsNotReps: true } : {}),
    ...(parts ? { parts } : {}),
    ...(partDeviations.length && input.mainParts ? { mainParts: input.mainParts } : {}),
  };
}

/** A feed ring needs four fields, not the whole report. */
export interface ExecutionSummary extends TogetherFacts {
  activityId: string;
  status: ExecutionVerdict['status'];
  score: number | null;
  direction: ExecutionDirection;
  workoutName: string | null;
  /** See `ExecutionVerdict.partsNotReps`. Only present when true. */
  partsNotReps?: boolean;
  matchedLane?: ExecutionVerdict['matchedLane'];
  laneSource?: ExecutionVerdict['laneSource'];
  /** `score_one_truth`: something of it could not be read this time, so there is no score rather than another one. Ask again. Only present when true. */
  unread?: true;
}

/** A run whose score is not known this time (`ExecutionSummary.unread`). */
export const unreadSummary = (activityId: string): ExecutionSummary =>
  ({ activityId, status: 'ungraded', score: null, direction: 'unknown', workoutName: null, unread: true });

/**
 * The message key for a direction. Every renderer goes through this, so "did not
 * complete all the reps" is never said of a plan the coach wrote without a repeat.
 */
export function directionKey(v: { direction: ExecutionDirection; partsNotReps?: boolean }): string {
  return `dir_${directionWords(v)}`;
}

/** Which words a direction takes: parts missing of a plan with no repeats has its own, since "reps" would be untrue. */
export function directionWords(v: { direction: ExecutionDirection; partsNotReps?: boolean }): ExecutionDirection | 'incomplete_parts' {
  return v.direction === 'incomplete' && v.partsNotReps ? 'incomplete_parts' : v.direction;
}

export function toExecutionSummary(verdict: ExecutionVerdict): ExecutionSummary {
  return {
    activityId: verdict.activityId,
    status: verdict.status,
    score: verdict.score,
    direction: verdict.direction,
    workoutName: verdict.workoutName,
    ...(verdict.partsNotReps ? { partsNotReps: true } : {}),
    ...(verdict.matchedLane ? { matchedLane: verdict.matchedLane, laneSource: verdict.laneSource } : {}),
    ...(verdict.togetherKm != null ? { togetherKm: verdict.togetherKm, togetherPieces: verdict.togetherPieces } : {}),
  };
}

// ── Presentation constants ──────────────────────────────────────────────────
// Colour lives here, next to the enum it keys off, because three surfaces render
// the same verdict (feed ring, detail header, coach board) and a direction that
// is blue in one and orange in another is worse than no colour at all.
//
// Straight out of the design tokens: brand blue for fast, band-3 orange for slow,
// the feedback screen's green for on target, accent-red for a session that swung
// both ways, ink-300 for nothing to say.

// The distance pair follows the pace pair, and it had them backwards: doing MORE
// than was asked was orange while doing LESS was blue, so on one board a runner
// who cut the session short read calmer than one who overshot it. Over is the
// blue, under is the orange, matching too_fast/too_slow one line up.
export const DIRECTION_COLOR: Record<ExecutionDirection, string> = {
  on_target: '#16a34a',
  // The same orange as `too_short`: both are "less of the session than the plan
  // asked for", one in kilometres and one in reps.
  incomplete: '#FF5315',
  too_fast: '#1525FF',
  too_slow: '#FF5315',
  mixed: '#AD3838',
  too_long: '#159AFF',
  too_short: '#FF5315',
  unknown: '#B9B9B9',
};

/**
 * THE SAME COLOURS, DARKENED FOR TEXT. Use these wherever a direction colours a
 * GLYPH; keep `DIRECTION_COLOR` for arcs, pins, dots, bars and washes.
 *
 * The audit caught it on the runs list: the execution badge sits on the page
 * tint (#DFDFDF), and `on_target` green measures 2.47:1 there — the score, the
 * percent sign and the verdict sentence all failed AA on the one row that has
 * something to say. It is 3.26:1 on a white card too, so this was never only
 * about the tint; the badge is just where it is worst.
 *
 * Same move as `accent.900`, `band-N-ink` and `accent-red-ink` in the Tailwind
 * config, and for the same reason: the fills keep the hue the design delivered
 * and only the label darkens. Each value below holds its own hue and clears
 * 4.5:1 against the WORST surface the app produces, the page tint:
 *
 *   on_target  #14532d  6.8:1     (= accent.900)
 *   too_fast   #1525FF  5.8:1     (brand-600 already passes — unchanged)
 *   too_slow   #8A2B08  6.5:1     (= band-3-ink; #FF5315 was 2.4:1)
 *   too_long   #0B5285  6.1:1     (= band-2-ink; #159AFF was 2.2:1)
 *   mixed      #8F2B2B  5.5:1     (= accent-red-ink)
 *   unknown    #5F5F5F  4.8:1     (= ink-400; #B9B9B9 is a border colour)
 */
export const DIRECTION_INK: Record<ExecutionDirection, string> = {
  on_target: '#14532d',
  incomplete: '#8A2B08',
  too_fast: '#1525FF',
  too_slow: '#8A2B08',
  mixed: '#8F2B2B',
  too_long: '#0B5285',
  too_short: '#8A2B08',
  unknown: '#5F5F5F',
};

/** Ring fill for a score, when there is no direction to colour by. */
export const NEUTRAL_RING_COLOR = '#B9B9B9';

/**
 * Per-rep and per-metric pace verdicts. Same three colours as the directions
 * they aggregate into, so a chart of four blue reps and a blue "too fast"
 * headline are visibly the same statement.
 */
export const PACE_STATUS_COLOR: Record<PaceStatus, string> = {
  on_target: DIRECTION_COLOR.on_target,
  faster: DIRECTION_COLOR.too_fast,
  slower: DIRECTION_COLOR.too_slow,
  unknown: DIRECTION_COLOR.unknown,
};

/** The text companion of the row above — see `DIRECTION_INK`. */
export const PACE_STATUS_INK: Record<PaceStatus, string> = {
  on_target: DIRECTION_INK.on_target,
  faster: DIRECTION_INK.too_fast,
  slower: DIRECTION_INK.too_slow,
  unknown: DIRECTION_INK.unknown,
};
