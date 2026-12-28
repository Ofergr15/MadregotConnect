import { ParsedWorkout, WorkoutStep } from '../ai/types';
import { ASSUMED_PACE, stepDistanceRange } from '../plans/step-estimate';
import { isRunType } from './load';
import { againstRange, shareOfRange, writtenKmRange } from '../plans/plan-range';

// ── Adherence engine ────────────────────────────────────────────────────────
// Pure functions that compare a coach's PLANNED workouts to what an academy
// athlete ACTUALLY did (synced Garmin/Strava activities). No DB access here so
// it can be unit-tested; the API route feeds it plain objects.
//
// Units: distances in METERS, durations in SECONDS, paces in SECONDS PER KM
// (smaller pace = faster) — matching athlete_activities and WorkoutStep.

export type MetricStatus = 'on_target' | 'under' | 'over' | 'unknown';
export type PaceStatus = 'on_target' | 'faster' | 'slower' | 'unknown';

export interface AdherenceTolerances {
  distance: number; // fraction, e.g. 0.15 = ±15%
  duration: number; // fraction
  paceSec: number;  // ± SECONDS per km, e.g. 10 → a 5:00 target is good from 4:50 to 5:10
  /**
   * ± BPM around a planned heart-rate band, for steps the coach wrote in HR rather
   * than pace (see lib/academy/segments.ts, assessHr). 5 is a placeholder pending the
   * coach's own number — the same status `paceSec` had before 2026-09-06 — and like
   * paceSec it is deliberately not tighter than the measurement: a chest-strap-less
   * wrist reading drifts several beats on its own, and HR lags the effort by 20-30
   * seconds at the start of every interval.
   *
   * Optional because a dozen call sites build this object literally and predate heart
   * rate entirely; every reader falls back to the default above, so an old caller
   * grades HR exactly as a new one does.
   */
  hrBpm?: number;
  /** The club's switch `run_no_distance_half_time` (settings-server): how a run with no distance is read, see `readNoKm`. */
  noKmByTime?: true;
}

/**
 * ± BPM, as its own constant because `AdherenceTolerances.hrBpm` is optional (old
 * call sites) and so cannot be read as a guaranteed number for a default parameter.
 */
export const DEFAULT_HR_TOLERANCE_BPM = 5;

// paceSec was 5; widened to 10 by coach decision on 2026-09-06. ±5 s/km is inside the
// noise of the evidence it is applied to — GPS distance error alone moves a 20 km block
// by a few seconds per km — so it was failing athletes for less than the measurement can
// resolve. The academy settings screen overrides this per club; nothing is stored there
// today, so this constant is what every verdict in the app actually uses.
export const DEFAULT_TOLERANCES: AdherenceTolerances = {
  distance: 0.15,
  duration: 0.15,
  paceSec: 10,
  hrBpm: DEFAULT_HR_TOLERANCE_BPM,
};

// What the athlete was supposed to do on a given day (derived from a ParsedWorkout).
export interface PlannedWorkout {
  date: string; // YYYY-MM-DD (athlete-local calendar day)
  name: string;
  /**
   * The plan's own deterministic key for this workout (see lib/plans/normalize-plan).
   * Present so a caller can hand `assessWeek` the attribution that
   * activity_plan_matches already holds instead of it re-guessing by date.
   */
  workoutKey?: string;
  /**
   * An optional session ("ערב - אופציה"): graded when it is run, never counted as planned
   * and never "not done" — the screens, the counts and the reminder agree on that.
   */
  optional?: boolean;
  /** Its day has two workouts and a run that is matched to neither (same-day.ts): nobody knows whether this one was done. */
  runUnknown?: true;
  /** A rest row (no steps): never put on a watch, so never missing from one. */
  restRow?: true;
  distanceMin: number; // meters
  distanceMax: number; // meters
  /** The coach wrote the distance as a range: graded by its two ends (lib/plans/plan-range). */
  distanceWritten?: true;
  /** The coach wrote kilometres, one number or a range: such a day is judged on distance, whatever its steps say in time. */
  distanceFromCoach?: true;
  /**
   * The time to grade against when the kilometres are a written range and the time is only those
   * kilometres at their pace: the same range in time. Without it the shorter end of "8–13" is
   * "too little time" of a session nobody gave a time.
   */
  gradedDuration?: { min: number; max: number };
  durationSec: number; // estimated planned moving time
  /**
   * The top of a stated time range ("40-50 דק׳" → durationSec 2400, durationMaxSec 3000).
   * Set only when the plan gives a range; the duration is then graded against the whole
   * range, not its short end (a 50-minute run of a 40-50 minute session is on target).
   */
  durationMaxSec?: number;
  paceMin?: number; // sec/km, fastest planned work pace
  paceMax?: number; // sec/km, slowest planned work pace
  /**
   * The only band a whole-run average pace may fairly be graded against: set when
   * one pace covers almost the entire session, undefined for a structured session
   * where a single average says nothing. `paceMin`/`paceMax` above stay the work
   * band — what the coach prescribed and what the UI shows. See
   * computeGradedPaceBand.
   */
  gradedPaceMin?: number;
  gradedPaceMax?: number;
  /**
   * True when `durationSec` had to invent a number — an open-ended ("Lap Button")
   * step, or a distance step with no pace to convert it. An estimate must not be
   * graded: see assessWorkout.
   */
  durationEstimated: boolean;
}

/**
 * Planned distance of a set of sessions, metres: the mid-point of each one's range.
 * One rule for "km planned" wherever km are drawn against the plan: the trainee km
 * chart (computeAthleteWeekHistory, api/academy/me) and the pack week aggregate
 * (lib/club/pack-week). Callers choose WHICH sessions (optional / before-join out).
 */
export function plannedMidpointMetres(planned: PlannedWorkout[]): number {
  return Math.round(planned.reduce((sum, p) => sum + (p.distanceMin + p.distanceMax) / 2, 0));
}

// A completed activity, already normalized to the athlete-local calendar day.
export interface ActualActivity {
  id: string;
  date: string; // YYYY-MM-DD
  distance: number; // meters
  duration: number; // seconds (total elapsed)
  movingDuration?: number | null; // seconds
  averagePace?: number | null; // sec/km
  /** Average HR of the run, bpm. Read only where something needs it (the pace suggestion). */
  averageHr?: number | null;
  activityType?: string;
  /** The workout was recorded in this many pieces, and the figures are of all of them (plan-execution/pieces.ts). */
  pieces?: number;
}

export interface WorkoutAdherence {
  date: string;
  name: string;
  completed: boolean;
  planned: PlannedWorkout;
  actual: ActualActivity | null;
  /** The day's runs do not say for certain whether it was done: neither done nor missed, and in no count. */
  notJudged?: true;
  /**
   * Only with `noKmByTime`. A session in km, run with no distance (a treadmill) for at least half of its time. It was done, and
   * how much of it nobody measured: nothing of it is graded, no screen gives it a percent and no average counts it
   * (`averageScore`). `distance.actual` stays the 0 that was recorded.
   */
  noDistance?: true;
  /** Only with `noKmByTime`. The same run of a session that its minutes carry: judged by its minutes alone. */
  byMinutes?: true;
  /** With `byMinutes`: some of its steps are in metres, which no lap of this run can show. */
  metreSteps?: true;
  distance: { status: MetricStatus; plannedMin: number; plannedMax: number; actual: number | null; pct: number | null; /** See PlannedWorkout.distanceWritten. */ written?: true; /** With `written`: the share of the range (plan-range `shareOfRange`); `pct` is against its middle. */ rangePct?: number };
  // `estimated` = the plan never stated a time, so `planned` is this engine's own
  // guess and `status` is forced to 'unknown' rather than graded.
  duration: { status: MetricStatus; planned: number; plannedMax?: number; actual: number | null; pct: number | null; estimated: boolean; /** The coach wrote the time as a range. */ written?: true; /** See PlannedWorkout.gradedDuration. */ graded?: { min: number; max: number } };
  // `plannedMin`/`plannedMax` are the WORK band — what to show the athlete.
  // `comparedMin`/`comparedMax` are the band `status` was actually judged against
  // (the whole-session band when the session has non-work steps).
  pace: {
    status: PaceStatus;
    plannedMin: number | null;
    plannedMax: number | null;
    comparedMin: number | null;
    comparedMax: number | null;
    actual: number | null;
  };
  // 0..1 — fraction of computable metrics that were on target (0 if missed). 1 with `noDistance`: averages leave it out.
  score: number;
}

export interface WeekAdherence {
  /** Prescribed sessions only: an optional one is not "planned". */
  plannedCount: number;
  completedCount: number;
  completionRate: number; // 0..1
  avgScore: number | null; // 0..1 across planned workouts (`averageScore`); null = all of them were run with no distance
  workouts: WorkoutAdherence[];
  /** The week's runs no session claimed (a run on a rest day, a second run): shown on their own. */
  unmatched?: ActualActivity[];
}

// ── Planned-metric extraction ───────────────────────────────────────────────

/**
 * Distance in meters for one step.
 *
 * The arithmetic lives in `lib/plans/step-estimate.ts` — this used to be a
 * hand-kept copy of it, carrying the comment "mirrors the estimator in the
 * weekly dashboard route so planned distances stay consistent across the app",
 * which is a note saying the copy was manual and would eventually be wrong. It
 * was: the copy priced a walking recovery at running pace and inverted its range
 * on a one-sided pace. `assumeOpenBlocks` preserves this engine's answer for an
 * open-ended warmup — an adherence score that ignores the warmup marks the
 * athlete over-distance for running it.
 */
export function computeStepDistance(step: WorkoutStep): { min: number; max: number } {
  return stepDistanceRange(step, { assumeOpenBlocks: true }).range;
}

/**
 * Planned moving time in seconds for one step, and whether getting there
 * required inventing a number.
 *
 * `estimated` is the honesty flag. A "run 10 km at 5:00/km" step yields an exact
 * 3000 s. But an open-ended step ("Lap Button Press") or a distance with no pace
 * only yields a duration because this function falls back to the shared assumed
 * pace band or a flat 10/40-minute guess — and grading a coach's plan against this engine's own
 * guess at ±15% is not a measurement, it's noise. Measured over 882 completed
 * production workouts, that comparison produced 393 'over' and 243 'under'
 * against only 246 'on_target'.
 */
function computeStepDuration(step: WorkoutStep): { sec: number; estimated: boolean } {
  if (step.repeatCount && step.repeatSteps) {
    let sub = 0;
    let estimated = false;
    for (const s of step.repeatSteps) {
      const d = computeStepDuration(s);
      sub += d.sec;
      estimated = estimated || d.estimated;
    }
    return { sec: sub * step.repeatCount, estimated };
  }
  if (step.durationType === 'time' && step.durationValue) {
    return { sec: step.durationValue, estimated: false };
  }
  if (step.durationType === 'distance' && step.durationValue) {
    const hasPace = Boolean(step.targetPaceMinPerKm);
    const paceMin = step.targetPaceMinPerKm || ASSUMED_PACE.running.min;
    // The step's OWN min before the generic default: a one-sided pace means one
    // pace, so a step prescribed at 6:40/km must not average in a 6:00/km max
    // nobody wrote and come out faster than the prescription.
    const paceMax = step.targetPaceMaxPerKm || step.targetPaceMinPerKm || ASSUMED_PACE.running.max;
    const avgPace = (paceMin + paceMax) / 2; // sec/km
    return { sec: Math.round((step.durationValue / 1000) * avgPace), estimated: !hasPace };
  }
  if (step.durationType === 'open') {
    if (step.type === 'warmup' || step.type === 'cooldown') return { sec: 10 * 60, estimated: true };
    if (step.type === 'active' || step.type === 'interval') return { sec: 40 * 60, estimated: true };
    // rest / recovery, open-ended — the "Lap Button Press" recovery between
    // intervals, which is how most interval sessions are actually written.
    //
    // This used to fall through to the 0/not-estimated return below, and that was
    // the single worst case in this file: 6×(400 m @ 4:00 + open rest) computed a
    // planned time of about ten minutes, flagged as EXACT because no individual
    // step had estimated its own duration, and was then graded at ±15% against a
    // real session of thirty-plus minutes. Every athlete running a written
    // interval workout was told they went 'over' on time. Same false negative the
    // rest of this file exists to prevent, arriving through the one branch nobody
    // had written a case for.
    //
    // 90 s is a plain guess at a rest interval, in the same spirit as the 10 and
    // 40 minutes above — and, like those, it comes with estimated: true, so it
    // improves the number the athlete SEES while keeping the metric out of the
    // score entirely. See assessWorkout.
    if (step.type === 'rest' || step.type === 'recovery') return { sec: 90, estimated: true };
  }
  return { sec: 0, estimated: false };
}

// Every leaf step, with repeats expanded in place so a set of 6×400 m counts six
// times towards a weighted average rather than once.
function flattenSteps(steps: WorkoutStep[]): WorkoutStep[] {
  const flat: WorkoutStep[] = [];
  const walk = (ss: WorkoutStep[], times: number) => {
    for (const s of ss) {
      if (s.repeatSteps && s.repeatSteps.length) {
        walk(s.repeatSteps, times * (s.repeatCount || 1));
      } else {
        for (let i = 0; i < times; i++) flat.push(s);
      }
    }
  };
  walk(steps, 1);
  return flat;
}

// Gather the planned "work" pace band (sec/km) across steps that carry a pace.
// Warmup/cooldown/rest/recovery are excluded when there are real work steps, so
// an interval session's band reflects the intervals, not the jog.
function computePaceBand(steps: WorkoutStep[]): { min?: number; max?: number } {
  const flat = flattenSteps(steps);

  const paced = flat.filter(s => s.targetType === 'pace' && s.targetPaceMinPerKm);
  const work = paced.filter(s => s.type === 'interval' || s.type === 'active');
  const pool = work.length ? work : paced;
  if (!pool.length) return {};

  let min = Infinity;
  let max = -Infinity;
  for (const s of pool) {
    const lo = s.targetPaceMinPerKm!;
    const hi = s.targetPaceMaxPerKm || s.targetPaceMinPerKm!;
    if (lo < min) min = lo;
    if (hi > max) max = hi;
  }
  return { min, max };
}

/** A single pace band must cover this much of the planned distance to be gradable. */
const SINGLE_PACE_COVERAGE = 0.9;

/**
 * The band an activity's *whole-run average pace* may legitimately be graded
 * against — and nothing when there isn't one.
 *
 * `assessPace` only ever receives `activity.average_pace`: one number for the
 * entire run. Comparing that to the work-only band from `computePaceBand` above
 * compares two different quantities. An athlete who jogs a 2 km warmup at 5:30 and
 * then nails 8×400 m at 4:00 has a whole-run average nowhere near 4:00, and ±5
 * s/km cannot absorb the difference: of 307 completed production interval sessions
 * graded that way, 139 were reported "slower than target" — athletes told they
 * missed a workout they actually hit.
 *
 * The fix is NOT to predict what the session average "should" have been. That was
 * tried and measured, and it is worse (209 of the same 307 came out 'slower'):
 * recovery jogs and drills carry no pace target, so any predicted average leaves
 * them out while the athlete's real average includes every slow metre of them.
 *
 * So: grade pace only when one band covers ≥90% of the planned distance — a
 * continuous easy/tempo/long run, where the average IS the prescription. For a
 * structured session, one average genuinely cannot answer "did you hit your
 * intervals"; that question is answered lap-by-lap by /api/academy/segments, and
 * the honest verdict here is 'unknown' (excluded from the score).
 */
function computeGradedPaceBand(steps: WorkoutStep[]): { min?: number; max?: number } {
  const flat = flattenSteps(steps);

  let totalMeters = 0;
  const byBand = new Map<string, { min: number; max: number; meters: number }>();

  for (const step of flat) {
    const d = computeStepDistance(step);
    const meters = (d.min + d.max) / 2;
    if (meters <= 0) continue;
    totalMeters += meters;
    if (step.targetType !== 'pace' || !step.targetPaceMinPerKm) continue;
    const min = step.targetPaceMinPerKm;
    const max = step.targetPaceMaxPerKm || step.targetPaceMinPerKm;
    const key = `${min}-${max}`;
    const entry = byBand.get(key) || { min, max, meters: 0 };
    entry.meters += meters;
    byBand.set(key, entry);
  }

  if (totalMeters <= 0) return {};
  for (const band of byBand.values()) {
    if (band.meters / totalMeters >= SINGLE_PACE_COVERAGE) return { min: band.min, max: band.max };
  }
  return {};
}

/**
 * The long end of a step's time: `durationMaxValue` when the plan states a range
 * ("40-50 דק׳", lib/plans/auto-fix + day-session/workout), else `sec` as computed.
 * Repeats sum their inner steps' long ends.
 */
function stepDurationMaxSec(step: WorkoutStep, sec: number): number {
  if (step.repeatCount && step.repeatSteps) {
    let sub = 0;
    for (const s of step.repeatSteps) sub += stepDurationMaxSec(s, computeStepDuration(s).sec);
    return sub * step.repeatCount;
  }
  if (step.durationType === 'time' && step.durationValue && step.durationMaxValue && step.durationMaxValue > step.durationValue) {
    return step.durationMaxValue;
  }
  return sec;
}

/** See PlannedWorkout.gradedDuration. Null when any of it was prescribed in time, which stands as written. */
function writtenRangeInTime(steps: WorkoutStep[], sec: number, minM: number, maxM: number): { min: number; max: number } | null {
  const flat = flattenSteps(steps);
  if (flat.some((s) => s.durationType !== 'distance')) return null;
  const metres = flat.reduce((sum, s) => sum + (s.durationValue || 0), 0);
  if (metres <= 0) return null;
  return { min: Math.round(sec * Math.min(1, minM / metres)), max: Math.round(sec * Math.max(1, maxM / metres)) };
}

/** What a run with no distance is read by. */
interface NoKmFacts {
  /** Asked for in kilometres: the coach wrote them, or the steps in metres take at least as long as the steps in minutes. */
  inKm: boolean;
  metreSteps: boolean;
  /** Only when the time is our estimate and the written minutes are most of it ("40 min + 4×100 m", no pace): those minutes. */
  writtenSec: number | null;
  /** The time it asks for at the least: the written minutes, else our estimate for its (lower) kilometres. */
  leastSec: number;
}

/** Beside the planned workout and not in it: the answers send that object as it is. */
const noKmFacts = new WeakMap<PlannedWorkout, NoKmFacts>();

function noKmFactsOf(workout: ParsedWorkout, planned: PlannedWorkout): NoKmFacts {
  let minutes = 0, metres = 0, stepM = 0;
  for (const s of flattenSteps(workout.steps)) {
    stepM += computeStepDistance(s).min;
    if (!s.durationValue) continue;
    if (s.durationType === 'time') minutes += s.durationValue;
    else if (s.durationType === 'distance') metres += computeStepDuration(s).sec;
  }
  const inKm = !!planned.distanceWritten || !!planned.distanceFromCoach || (metres > 0 && metres >= minutes);
  const writtenSec = planned.durationEstimated && minutes * 2 > planned.durationSec ? minutes : null;
  // The steps may hold only part of the km the coach wrote, or the top of the range: their time is for their own km.
  const atStepPace = planned.durationSec > 0 && stepM * 2 >= planned.distanceMin;
  const kmSec = atStepPace && stepM > 0
    ? planned.durationSec * (planned.distanceMin / stepM)
    : (planned.distanceMin / 1000) * ((ASSUMED_PACE.running.min + ASSUMED_PACE.running.max) / 2);
  return { inKm, metreSteps: metres > 0, writtenSec, leastSec: inKm ? kmSec : writtenSec ?? planned.durationSec };
}

/**
 * With `noKmByTime`: how a run with 0 km of a session that has km is read. Null = read the usual way, 0% of its km, and that is also
 * the answer for one shorter than half of the session's time. A distance that is null, or has not arrived yet, reaches here as 0
 * too (`Number(r.distance) || 0` in every reader). Nothing of this is stored: once the distance is there, the run is graded by it.
 */
function readNoKm(planned: PlannedWorkout, actual: ActualActivity | null, tol: AdherenceTolerances): { by: 'nothing' | 'minutes'; facts: NoKmFacts; ranSec: number } | null {
  const facts = tol.noKmByTime ? noKmFacts.get(planned) : undefined;
  if (!facts || !actual || actual.distance > 0 || !(planned.distanceMax > 0)) return null;
  // With no distance some watches call none of the time moving.
  const ranSec = actual.movingDuration || actual.duration || 0;
  if (!(facts.leastSec > 0) || ranSec * 2 < facts.leastSec) return null;
  // By its minutes when they carry the session and are written. With mostly open steps it has neither measure.
  const by = !facts.inKm && (!planned.durationEstimated || facts.writtenSec != null) ? 'minutes' : 'nothing';
  return { by, facts, ranSec };
}

export function buildPlannedWorkout(workout: ParsedWorkout, date: string): PlannedWorkout {
  // Prefer coach-provided explicit distances (km) when present.
  let distanceMin = 0;
  let distanceMax = 0;
  const written = writtenKmRange(workout);
  if (written) {
    distanceMin = written.min * 1000;
    distanceMax = written.max * 1000;
  } else if (workout.distanceMinKm) {
    distanceMin = workout.distanceMinKm * 1000;
    distanceMax = (workout.distanceMaxKm || workout.distanceMinKm) * 1000;
  } else {
    for (const step of workout.steps) {
      const d = computeStepDistance(step);
      distanceMin += d.min;
      distanceMax += d.max;
    }
  }

  let durationSec = 0;
  let durationMaxSec = 0;
  let durationEstimated = false;
  for (const step of workout.steps) {
    const d = computeStepDuration(step);
    durationSec += d.sec;
    durationMaxSec += stepDurationMaxSec(step, d.sec);
    durationEstimated = durationEstimated || d.estimated;
  }
  const gradedDuration = written && !durationEstimated && durationSec > 0 ? writtenRangeInTime(workout.steps, durationSec, distanceMin, distanceMax) : null;
  const band = computePaceBand(workout.steps);
  const gradedBand = computeGradedPaceBand(workout.steps);

  const planned: PlannedWorkout = {
    date,
    name: workout.name,
    workoutKey: workout.workoutKey,
    ...(workout.optional ? { optional: true } : {}),
    ...(workout.steps.length ? {} : { restRow: true as const }),
    distanceMin: Math.round(distanceMin),
    distanceMax: Math.round(distanceMax),
    ...(written ? { distanceWritten: true as const } : {}),
    ...(workout.distanceMinKm ? { distanceFromCoach: true as const } : {}),
    ...(gradedDuration ? { gradedDuration } : {}),
    durationSec,
    ...(durationMaxSec > durationSec ? { durationMaxSec } : {}),
    // A workout with no timed step at all has nothing to grade either.
    durationEstimated: durationEstimated || durationSec <= 0,
    paceMin: band.min,
    paceMax: band.max,
    gradedPaceMin: gradedBand.min,
    gradedPaceMax: gradedBand.max,
  };
  noKmFacts.set(planned, noKmFactsOf(workout, planned));
  return planned;
}

// ── Assessment ──────────────────────────────────────────────────────────────

function assessRange(actual: number | null, min: number, max: number, tol: number): MetricStatus {
  if (actual == null || max <= 0) return 'unknown';
  const lower = min * (1 - tol);
  const upper = max * (1 + tol);
  if (actual < lower) return 'under';
  if (actual > upper) return 'over';
  return 'on_target';
}

// Pace tolerance is ± SECONDS per km around the planned band. e.g. a 5:00 target
// with paceSec=10 is good from 4:50 (290s) to 5:10 (310s); 4:49 is too fast, 5:11 too slow.
export function assessPace(actual: number | null, min?: number, max?: number, paceSec = DEFAULT_TOLERANCES.paceSec): PaceStatus {
  if (actual == null || min == null || max == null) return 'unknown';
  const lower = min - paceSec; // faster bound (smaller number)
  const upper = max + paceSec; // slower bound
  if (actual < lower) return 'faster';
  if (actual > upper) return 'slower';
  return 'on_target';
}

export function assessWorkout(
  planned: PlannedWorkout,
  actual: ActualActivity | null,
  tol: AdherenceTolerances = DEFAULT_TOLERANCES
): WorkoutAdherence {
  const completed = actual != null;
  const noKm = readNoKm(planned, actual, tol);
  const noDistance = noKm?.by === 'nothing', byMinutes = noKm?.by === 'minutes';
  // The minutes that were written, up to those with our guess of the rest (strides, open recoveries).
  const minutes = byMinutes && planned.durationEstimated ? { min: noKm!.facts.writtenSec!, max: planned.durationMaxSec ?? planned.durationSec } : null;

  const distStatus: MetricStatus = noKm ? 'unknown' : planned.distanceWritten && actual?.distance != null
    ? againstRange(actual.distance, planned.distanceMin, planned.distanceMax)
    : assessRange(actual?.distance ?? null, planned.distanceMin, planned.distanceMax, tol.distance);
  const actualDuration = noKm ? noKm.ranSec : actual ? (actual.movingDuration ?? actual.duration) : null;
  const timeWritten = !planned.durationEstimated && !!planned.durationMaxSec;
  // Only grade time the coach actually prescribed — see PlannedWorkout.durationEstimated.
  const durStatus: MetricStatus = minutes
    ? assessRange(actualDuration, minutes.min, minutes.max, tol.duration)
    : noDistance || planned.durationEstimated
    ? 'unknown'
    : timeWritten && actualDuration != null
      ? againstRange(actualDuration, planned.durationSec, planned.durationMaxSec!)
      : assessRange(actualDuration, planned.gradedDuration?.min ?? planned.durationSec, planned.gradedDuration?.max ?? planned.durationMaxSec ?? planned.durationSec, tol.duration);

  // `actual.averagePace` is the average over the WHOLE run. No fallback to the
  // work band: that comparison is the bug computeGradedPaceBand exists to fix, so
  // a structured session stays 'unknown' here and is graded per segment instead.
  const comparedMin = planned.gradedPaceMin;
  const comparedMax = planned.gradedPaceMax;
  const paceStatus = noDistance ? 'unknown' : assessPace(actual?.averagePace ?? null, comparedMin, comparedMax, tol.paceSec);

  // Score = fraction of computable metrics that landed on target. Missed = 0.
  let scored = 0;
  let onTarget = 0;
  if (completed) {
    if (distStatus !== 'unknown') { scored++; if (distStatus === 'on_target') onTarget++; }
    if (durStatus !== 'unknown') { scored++; if (durStatus === 'on_target') onTarget++; }
    if (paceStatus !== 'unknown') { scored++; if (paceStatus === 'on_target') onTarget++; }
  }
  const score = completed ? (scored ? onTarget / scored : 1) : 0;

  const distPct = actual && !noKm && planned.distanceMax > 0
    ? actual.distance / ((planned.distanceMin + planned.distanceMax) / 2)
    : null;
  const durPct = actualDuration && !noDistance && planned.durationSec > 0
    ? actualDuration / ((planned.durationSec + (planned.durationMaxSec ?? planned.durationSec)) / 2)
    : null;

  return {
    date: planned.date,
    name: planned.name,
    completed,
    planned,
    actual,
    ...(noDistance ? { noDistance: true as const } : {}),
    ...(byMinutes ? { byMinutes: true as const, ...(noKm!.facts.metreSteps ? { metreSteps: true as const } : {}) } : {}),
    distance: { status: distStatus, plannedMin: planned.distanceMin, plannedMax: planned.distanceMax, actual: actual?.distance ?? null, pct: distPct, ...(planned.distanceWritten ? { written: true as const, ...(actual?.distance != null && !noKm ? { rangePct: shareOfRange(actual.distance, planned.distanceMin, planned.distanceMax) } : {}) } : {}) },
    duration: { status: durStatus, planned: planned.durationSec, ...(planned.durationMaxSec ? { plannedMax: planned.durationMaxSec } : {}), actual: actualDuration, pct: durPct, estimated: planned.durationEstimated, ...(timeWritten ? { written: true as const } : {}), ...(minutes ? { graded: minutes } : planned.gradedDuration ? { graded: planned.gradedDuration } : {}) },
    pace: {
      status: paceStatus,
      plannedMin: planned.paceMin ?? null,
      plannedMax: planned.paceMax ?? null,
      comparedMin: comparedMin ?? null,
      comparedMax: comparedMax ?? null,
      actual: actual?.averagePace ?? null,
    },
    score,
  };
}

// Pick the single activity on a date that best represents the planned workout:
// prefer the one closest to planned distance; if no planned distance, the longest.
export function pickActivityForDay(planned: PlannedWorkout, sameDay: ActualActivity[]): ActualActivity | null {
  if (!sameDay.length) return null;
  if (sameDay.length === 1) return sameDay[0];
  const target = (planned.distanceMin + planned.distanceMax) / 2;
  if (target > 0) {
    return [...sameDay].sort((a, b) => Math.abs(a.distance - target) - Math.abs(b.distance - target))[0];
  }
  return [...sameDay].sort((a, b) => b.distance - a.distance)[0];
}

/** The mean score of these sessions. One with `noDistance` has none: it is not in it, and with nothing left it is null. */
export function averageScore(sessions: Array<Pick<WorkoutAdherence, 'score' | 'noDistance'>>): number | null {
  const graded = sessions.filter((w) => !w.noDistance);
  return graded.length ? graded.reduce((sum, w) => sum + w.score, 0) / graded.length : null;
}

/**
 * `attribution` maps a workoutKey to the activity ids matched to it — normally
 * straight out of activity_plan_matches, so this engine grades exactly what
 * lib/plans/activity-matcher.ts attributed and what a coach manually overrode.
 *
 * It used to have no such input and paired purely by calendar date, which meant a
 * coach's manual correction changed nothing on the compliance screen, and a
 * session moved to the next day counted as missed. Days with no attribution still
 * fall back to the same-day pick, so an unmigrated activity_plan_matches (or an
 * athlete synced before matching ran) degrades to the old behaviour rather than
 * reporting an empty week.
 */
export function assessWeek(
  planned: PlannedWorkout[],
  activities: ActualActivity[],
  tol: AdherenceTolerances = DEFAULT_TOLERANCES,
  attribution?: Map<string, string[]>,
): WeekAdherence {
  // Only runs are graded against a run plan: a 40 km ride on a reps day is that session
  // not done, not "far over plan" — and its km are not the week's. The same list PRs, the
  // weekly km and the load engine use (an untyped activity counts as a run there too).
  const runs = activities.filter(a => isRunType(a.activityType));
  const byDate = new Map<string, ActualActivity[]>();
  for (const a of runs) {
    const arr = byDate.get(a.date) || [];
    arr.push(a);
    byDate.set(a.date, arr);
  }
  const byId = new Map(runs.map(a => [a.id, a]));

  const used = new Set<string>();
  const attributed = new Map<PlannedWorkout, ActualActivity>();

  // Attributed workouts claim their activity first, so a fallback same-day pick
  // can never steal one the matcher had already assigned to another day's session.
  // activity_plan_matches is unique on (athlete, plan, workout_key), so a key maps
  // to at most one activity.
  if (attribution?.size) {
    for (const p of planned) {
      const activityId = p.workoutKey ? attribution.get(p.workoutKey)?.[0] : undefined;
      const activity = activityId ? byId.get(activityId) : undefined;
      if (!activity || used.has(activity.id)) continue;
      used.add(activity.id);
      attributed.set(p, activity);
    }
  }

  const workouts: WorkoutAdherence[] = planned.map(p => {
    const attributedActivity = attributed.get(p);
    if (attributedActivity) return assessWorkout(p, attributedActivity, tol);
    if (p.runUnknown) return { ...assessWorkout(p, null, tol), notJudged: true as const };
    const sameDay = (byDate.get(p.date) || []).filter(a => !used.has(a.id));
    const match = pickActivityForDay(p, sameDay);
    if (match) used.add(match.id);
    return assessWorkout(p, match, tol);
  });

  // An optional session counts neither as planned nor as done-of-planned (U10).
  const prescribed = workouts.filter(w => !w.planned.optional && !w.notJudged);
  const plannedCount = prescribed.length;
  const completedCount = prescribed.filter(w => w.completed).length;
  const avgScore = plannedCount ? averageScore(prescribed) : 0;

  return {
    plannedCount,
    completedCount,
    completionRate: plannedCount ? completedCount / plannedCount : 0,
    avgScore,
    workouts,
    unmatched: runs.filter(a => !used.has(a.id)),
  };
}
