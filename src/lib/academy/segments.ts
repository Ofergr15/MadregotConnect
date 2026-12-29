import { ParsedWorkout, WorkoutStep } from '../ai/types';
import { assessPace, PaceStatus, DEFAULT_TOLERANCES, DEFAULT_HR_TOLERANCE_BPM } from './adherence';

// ── Per-segment planned-vs-actual verdicts ──────────────────────────────────
// Flatten a planned workout into an ordered list of executable steps (expanding
// repeats), align them to the actual laps a Garmin watch recorded (one lap per
// step when a pushed structured workout is run), and grade each step's pace.
//
// Units: distance METERS, duration SECONDS, pace SECONDS PER KM.

export interface PlannedSegment {
  index: number;
  type: WorkoutStep['type'];
  label: string;          // e.g. "Interval 400m" / "Rest"
  distanceM?: number;     // planned distance if known
  durationSec?: number;   // planned duration if time-based
  paceMin?: number;       // sec/km fastest planned pace
  paceMax?: number;       // sec/km slowest planned pace
  graded: boolean;        // false for rest/recovery/no-pace — shown but not scored
  /**
   * Which metric the COACH wrote this step in, and therefore the only metric it
   * may be judged on. A step written "דופק 150" is not a pace step that happens
   * to have a heart rate: an athlete who ran a lovely 4:10 at HR 168 did not do
   * that workout, and grading it on pace would call it perfect.
   *
   * `graded` above stays pace-only on purpose — the shipped deviation engines
   * (execution.ts, plan-execution/verdict.ts, effortRequirements, buildPlannedBands)
   * all read it as "has a pace band" and compute sec/km from it. HR steps get
   * their own flag instead of widening that one.
   */
  metric: 'pace' | 'hr' | 'none';
  /** Planned HR band. `kind` says whether the coach wrote bpm or % — see hrTargetOf. */
  hrTarget?: { kind: 'bpm' | 'pct'; min: number; max: number };
  /** True when this step can be graded on heart rate (has an HR target, isn't rest). */
  hrGraded: boolean;
  /**
   * The repeat count of the coach's repeat block this step was expanded from, or
   * undefined for a top-level step. Flattening must not lose it: without it a plan of
   * "2 km easy, 20 km at 4:25, cool-down" is indistinguishable from three reps, and a
   * run cut short read "did not complete all the reps" on a session that had none.
   */
  repeatOf?: number;
}

export interface Lap {
  distance: number;         // meters
  duration: number;         // seconds
  averagePace?: number | null; // sec/km (may be derived if absent)
  /**
   * bpm, the lap's average. Spelled the way `garmin/laps.ts` spells it on
   * `StoredLap` — every caller passes stored laps straight in as `Lap[]`, and a
   * second spelling here would type-check happily and read `undefined` forever.
   */
  averageHR?: number | null;
}

export interface SegmentVerdict {
  index: number;
  type: string;
  label: string;
  plannedPaceMin: number | null;
  plannedPaceMax: number | null;
  actualPace: number | null;   // sec/km
  actualDistanceM: number | null;
  status: PaceStatus;          // on_target | faster | slower | unknown
  graded: boolean;
  /**
   * The metric this segment's `status` was decided on. 'hr' when the plan was
   * written in heart rate — in which case `actualPace` is still filled in, but as
   * information, not as the verdict.
   */
  metric: 'pace' | 'hr' | 'none';
  /** Planned HR band in BPM, resolved through the athlete's anchor when the plan said %. */
  plannedHrMin: number | null;
  plannedHrMax: number | null;
  actualHr: number | null;
  /**
   * Set when the step HAS an HR target that could not be graded, so the screen can
   * say why instead of showing a blank verdict: 'no_anchor' (plan is in % and we
   * hold no max/threshold HR for this athlete), 'no_hr_data' (the watch recorded
   * no heart rate for the lap).
   */
  hrUngradedReason?: 'no_anchor' | 'no_hr_data';
}

export interface SegmentReport {
  aligned: boolean;            // did lap count line up with planned steps?
  segments: SegmentVerdict[];
  gradedCount: number;
  onTargetCount: number;
  reason?: string;             // when not aligned, why
}

const STEP_LABEL: Record<string, string> = {
  warmup: 'Warmup', cooldown: 'Cooldown', interval: 'Interval',
  active: 'Run', rest: 'Rest', recovery: 'Recovery',
};

/**
 * How long a step is, as it goes on a label: "2km", "400m", "15s", "4min", "1:30".
 *
 * Exported because the same step is labelled by two engines — this one off the plan,
 * `watch-steps` off the workout the device ran — and a step that reads "Interval 400m"
 * on one screen and "Interval 0.4km" on the other looks like two different steps.
 *
 * Seconds under a minute, and mm:ss for anything that isn't whole minutes: rounding to
 * minutes labelled the plan's 15-second strides "0min" and its 45-second recoveries
 * "1min", both of which reach the athlete's screen.
 */
export function lengthLabel(distanceM?: number | null, durationSec?: number | null): string | null {
  if (distanceM && distanceM > 0) {
    return distanceM >= 1000
      ? `${(distanceM / 1000).toFixed(distanceM % 1000 ? 1 : 0)}km`
      : `${Math.round(distanceM)}m`;
  }
  if (durationSec && durationSec > 0) {
    const sec = Math.round(durationSec);
    if (sec < 60) return `${sec}s`;
    if (sec % 60) return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
    return `${sec / 60}min`;
  }
  return null;
}

function segLabel(step: WorkoutStep): string {
  const base = STEP_LABEL[step.type] || step.type;
  const length = lengthLabel(
    step.durationType === 'distance' ? step.durationValue : null,
    step.durationType === 'time' ? step.durationValue : null,
  );
  return length ? `${base} ${length}` : base;
}

/**
 * One leaf step of a plan as a planned segment.
 *
 * Exported because two different walks of the same workout need the identical
 * reading of a step: this module expands repeats (the run order), while
 * `watch-steps` collapses them (the order Garmin indexes on the watch). If they
 * derived `graded` or the label separately they would drift, and a step would then
 * be scored on one screen and not the other.
 */
/**
 * Read a step's heart-rate target, and decide whether the coach wrote BPM or a
 * percentage.
 *
 * The parse has one pair of fields for both (`targetHrMinPct`), because the plans
 * it reads are written both ways — "75-80%" and "דופק 150" — and it had nowhere
 * else to put the second kind. So the number itself has to say which it is:
 * **over 100 is bpm, 100 or under is a percentage.** A human heart rate target is
 * never 85 bpm and a percentage is never 150; the one genuinely ambiguous value,
 * "100%", reads as a percentage, which is the safer of the two (a percentage needs
 * an anchor to grade, so it fails loudly instead of grading 100 bpm as easy).
 */
export function hrTargetOf(step: WorkoutStep): { kind: 'bpm' | 'pct'; min: number; max: number } | undefined {
  const min = step.targetHrMinPct;
  if (!min || min <= 0) return undefined;
  const max = step.targetHrMaxPct || min;
  return { kind: min > 100 ? 'bpm' : 'pct', min, max: Math.max(min, max) };
}

export function segmentFromStep(step: WorkoutStep, index: number): PlannedSegment {
  const isPace = step.targetType === 'pace' && !!step.targetPaceMinPerKm;
  const isRest = step.type === 'rest' || step.type === 'recovery';
  const hrTarget = step.targetType === 'heart_rate' ? hrTargetOf(step) : undefined;
  const graded = isPace && !isRest;
  const hrGraded = !!hrTarget && !isRest;
  return {
    index,
    type: step.type,
    label: segLabel(step),
    distanceM: step.durationType === 'distance' ? step.durationValue : undefined,
    durationSec: step.durationType === 'time' ? step.durationValue : undefined,
    paceMin: step.targetPaceMinPerKm,
    paceMax: step.targetPaceMaxPerKm || step.targetPaceMinPerKm,
    graded,
    // Pace wins when a step somehow carries both, because that is what the rest of
    // the engine already grades — the metric only flips to 'hr' when HR is the ONLY
    // thing the coach gave.
    metric: graded ? 'pace' : hrGraded ? 'hr' : 'none',
    hrTarget,
    hrGraded,
  };
}

/** Ordered, repeat-EXPANDED list of executable steps (the leaf run order). */
export function flattenPlannedSteps(workout: ParsedWorkout): PlannedSegment[] {
  const out: PlannedSegment[] = [];
  const walk = (steps: WorkoutStep[], repeatOf: number | undefined) => {
    for (const s of steps) {
      if (s.repeatCount && s.repeatSteps && s.repeatSteps.length) {
        for (let i = 0; i < s.repeatCount; i++) walk(s.repeatSteps, s.repeatCount);
      } else {
        const seg = segmentFromStep(s, out.length);
        out.push(repeatOf ? { ...seg, repeatOf } : seg);
      }
    }
  };
  walk(workout.steps, undefined);
  return out;
}

function lapPace(lap: Lap): number | null {
  if (lap.averagePace != null) return lap.averagePace;
  if (lap.distance > 0 && lap.duration > 0) return Math.round(lap.duration / (lap.distance / 1000));
  return null;
}

// ── Planned pace bands + chart-overlay projection ───────────────────────────
// The activity chart plots ACTUAL pace, one point per recorded split. Splits are
// NOT always 1km — an interval workout auto-laps per step (e.g. 630m fast, 131m
// slow). So to overlay the PLAN honestly we lay the planned steps out on a METER
// timeline as pace bands, then project those bands onto whatever distance bins
// the chart actually uses (the splits' cumulative ranges). Fast/slow planned
// segments then line up with the real fast/slow laps regardless of split size.

// A paced stretch of the plan on the meter timeline. sec/km; smaller = faster.
export interface PlannedBand {
  startM: number;
  endM: number;
  min: number; // fastest planned pace across this stretch
  max: number; // slowest planned pace across this stretch
}

// A planned point aligned to one chart bin (or null = no paced plan there).
export interface PlannedKmPoint {
  pace: number; // sec/km — band midpoint, for the center line
  min: number;  // sec/km — fastest
  max: number;  // sec/km — slowest
}

// Flatten the workout onto a meter timeline of paced bands. Distance steps use
// their meters; time steps estimate meters from target pace (m = s * 1000/pace);
// steps with no placeable length are skipped. Rests advance the cursor but add
// no band (leaving a gap the overlay honours).
export function buildPlannedBands(workout: ParsedWorkout): PlannedBand[] {
  const flat = flattenPlannedSteps(workout);
  const bands: PlannedBand[] = [];
  let cursor = 0;
  for (const seg of flat) {
    const mid = seg.paceMin && seg.paceMax ? (seg.paceMin + seg.paceMax) / 2 : (seg.paceMin || 0);
    let meters = 0;
    if (seg.distanceM && seg.distanceM > 0) meters = seg.distanceM;
    else if (seg.durationSec && seg.durationSec > 0 && mid > 0) meters = (seg.durationSec * 1000) / mid;
    if (meters <= 0) continue;
    const startM = cursor;
    cursor += meters;
    if (seg.graded && seg.paceMin) {
      bands.push({ startM, endM: cursor, min: seg.paceMin, max: seg.paceMax || seg.paceMin });
    }
  }
  return bands;
}

/**
 * True when a plan is one continuous run rather than a set of reps — i.e. whether
 * a per-kilometre chart of it is honest.
 *
 * Because `projectBandsToBins` below hands a bin the band that covers half of it,
 * the kilometre of a 4×2000 that straddles a rep and its 400 m recovery jog gets
 * drawn against the rep's band while the pace plotted on it includes the jog: a
 * rep the athlete nailed reads a minute per km slow. A continuous run has no such
 * seam — each bin's pace and each bin's band describe the same stretch of running.
 *
 * Read off the STEPS, deliberately, and not off the bands: a rest written as
 * "2 min" carries no pace, so `buildPlannedBands` can place no metres for it and
 * the four reps of a 4×2000 come back touching. By the bands alone that plan
 * looks perfectly continuous.
 *
 * Unpaced steps BEFORE the first target and after the last are not seams — a
 * warmup jog or a walk home just leaves those bins null.
 */
export function isContinuousPlan(workout: ParsedWorkout): boolean {
  const flat = flattenPlannedSteps(workout);
  const first = flat.findIndex((seg) => seg.graded);
  if (first < 0) return false;
  const last = flat.reduce((acc, seg, i) => (seg.graded ? i : acc), -1);
  // Any ungraded step in between is a stretch the plan set no pace for, whose
  // metres a neighbouring band would silently absorb: a rest, a recovery, or an
  // untargeted middle section. All three break the km frame the same way.
  for (let i = first; i <= last; i++) if (!flat[i].graded) return false;
  return true;
}

// Project paced bands onto ordered distance bins (meters each). Returns one point
// per bin, overlap-weighted; a bin less than half-covered by any paced band → null
// (the overlay breaks rather than drawing a value it can't justify). Pure &
// client-safe so the chart can call it directly.
export function projectBandsToBins(bands: PlannedBand[], binMeters: number[]): (PlannedKmPoint | null)[] {
  if (bands.length === 0) return binMeters.map(() => null);
  const out: (PlannedKmPoint | null)[] = [];
  let lo = 0;
  for (const width of binMeters) {
    const hi = lo + width;
    let covered = 0, wMin = 0, wMax = 0;
    for (const b of bands) {
      const os = Math.max(lo, b.startM);
      const oe = Math.min(hi, b.endM);
      const overlap = oe - os;
      if (overlap > 0) { covered += overlap; wMin += b.min * overlap; wMax += b.max * overlap; }
    }
    // `covered > 0` as well as the half-width rule: a zero-width bin satisfies
    // `covered >= 0` with nothing covered at all, and the averages below would
    // then divide 0 by 0 and put NaN into the overlay. Today's only caller
    // coerces a 0-distance split to 1000 m so it can't happen from there, but
    // this is exported as a pure utility for any chart to call.
    if (covered > 0 && covered >= width * 0.5) {
      const min = Math.round(wMin / covered);
      const max = Math.round(wMax / covered);
      out.push({ pace: Math.round((min + max) / 2), min, max });
    } else {
      out.push(null);
    }
    lo = hi;
  }
  return out;
}

// ── "Did they do the workout?" without the watch ────────────────────────────
// matchLapsToSteps below can only answer for a run that WAS the pushed structured
// workout: it needs one lap per planned step, which is what the watch produces
// when it drives the session. Most athletes don't run that way — they read the
// plan and press start — and for them every quality session came back
// `aligned: false`, i.e. "no idea", even when the laps plainly contain the work.
//
// So instead of aligning by position, look for the efforts. A planned set of
// 6×400 m at 3:55–4:05 is a question about the laps as a SET: are there six laps
// about 400 m long, run inside that band? Order doesn't matter, lap count doesn't
// matter, and the warmup, the jog home and a forgotten lap press don't break it.
//
// Two things this must never do. It must not confuse "didn't do the work" with
// "the laps can't show the work": an athlete who never touches the lap button gets
// Garmin's automatic 1 km laps, and no 400 m effort is visible in those at any
// pace, so a requirement with no distance-plausible lap is reported unverifiable
// rather than missed. And it must not confuse "didn't do the rep" with "didn't hit
// the pace" — a rep run fast, or 10 s/km slow, was still run. So each requirement
// reports `attempted` (laps of the right length at a plausible rep pace) beside
// `found` (of those, the ones inside the band), and only zero attempts is a miss.

export interface EffortRequirement {
  label: string;
  /**
   * The planned step type this requirement came from. A warmup/cooldown with an
   * easy band IS checked here (it is part of the session), but it is never "the
   * reps": anything that reads a requirement as the work must skip these (F10).
   */
  stepType?: WorkoutStep['type'];
  /** Target length of one rep in meters (time-based reps converted via target pace). */
  distanceM: number;
  /** Set when the plan wrote this rep as a duration. */
  durationSec?: number;
  /**
   * Which axis identifies this rep among the laps.
   *
   * `duration` for a rep the plan wrote in time, and it matters: converting "15 s
   * hard" to metres through the target pace only finds the rep if the athlete ran
   * it at roughly that pace, so a rep run 40 s/km off its target comes out the
   * wrong LENGTH and is reported as never run. Time is the thing the athlete
   * actually controlled — a 15 s lap is 15 s at any pace — and the watch recorded
   * it exactly. 105 of the plan's rep steps are written in time against 28 in
   * distance, so this is the common case, not the edge one.
   */
  matchBy: 'distance' | 'duration';
  paceMin: number;
  paceMax: number;
  needed: number;
  /** Laps credited as this rep — right length, run at a plausible rep pace. */
  attempted: number;
  /** Of those, how many were inside the pace band. `attempted - found` ran off pace. */
  found: number;
  /** sec/km of the credited laps, in the order they were run. */
  paces: number[];
  /** False when no lap is even close to `distanceM` — the laps can't answer this. */
  verifiable: boolean;
}

export type EffortVerdict = 'confirmed' | 'partial' | 'missed' | 'unverifiable';

export interface EffortReport {
  verdict: EffortVerdict;
  requirements: EffortRequirement[];
  /**
   * Over the verifiable requirements only: reps asked for, reps run, and reps run
   * at target pace. `attemptedTotal > foundTotal` is "did the session, off pace".
   */
  neededTotal: number;
  attemptedTotal: number;
  foundTotal: number;
  /**
   * True when the plan has a real repeat (a repeat block of 2 or more). Only then is
   * "reps" the right word for what the counts measure; otherwise they count the
   * session's parts. Wording only: the score does not read this.
   */
  repeatPlan?: boolean;
  lapCount: number;
  /** Typical lap length, for explaining an unverifiable verdict. */
  medianLapM: number | null;
  reason?: 'no_paced_plan' | 'no_laps' | 'laps_too_coarse';
}

export const isSideType = (type: string) => type === 'warmup' || type === 'cooldown';

/**
 * Row 180: is there anything in this plan besides its warm-up, its cool-down and rests? Only then are the two left out of
 * the repetitions. A plan that is one easy run, whatever its step is called, is graded as before.
 */
function hasWork(planned: PlannedSegment[]): boolean {
  return planned.some((seg) => !isSideType(seg.type) && !isRestType(seg.type));
}

/** How far a lap's length may be off the planned rep and still count as that rep. */
const EFFORT_DISTANCE_TOL = 0.2;

/** Same, on the duration axis, with a floor: 20% of a 15-second stride is 3 s, and
 *  a watch lap-press lands a second or two either side of the intended mark. */
const EFFORT_DURATION_TOL = 0.2;
const EFFORT_DURATION_FLOOR_SEC = 2;

/**
 * Longest TIMED block still treated as a rep. Beyond this it's a steady run, not
 * an effort to go looking for: "60 min at 4:40" converts to a 12,973 m
 * requirement that no lap will ever match, and the whole-run pace the adherence
 * engine already grades answers it properly. A rep written in METERS is kept at
 * any length — a 5 km tempo inside a longer run really is one effort — because
 * its length is the plan's number rather than an estimate off an assumed pace.
 */
const MAX_TIMED_REP_SEC = 20 * 60;

/**
 * How much slower than the band's slow edge a lap may be and still be credited as
 * an attempt at that rep. Needed because "did the rep" and "hit the pace" are two
 * different questions — a rep run 15 s/km slow was still run — but crediting by
 * length alone would count the recovery jogs, which in a 10×200 session are laps
 * of exactly 200 m. A recovery is typically 50–100% slower than the rep pace; 25%
 * separates the two without calling a bad rep a rest.
 */
const SLOW_REP_LIMIT = 1.25;

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/**
 * The paced work the plan asks for, as a set of requirements: one entry per
 * distinct (axis, size, pace band) with how many times it's repeated: a timed rep
 * and a distance rep are never one requirement, even when their sizes agree.
 *
 * Time-based reps ("4 min at 3:40") are converted to meters through their own
 * target pace, so a time interval is looked for the same way — the athlete's watch
 * recorded a distance either way.
 */
export function effortRequirements(planned: PlannedSegment[], sidesApart = false): EffortRequirement[] {
  const out: EffortRequirement[] = [];
  const byKey = new Map<string, EffortRequirement>();

  for (const seg of planned) {
    if (!seg.graded || !seg.paceMin) continue;
    const paceMin = seg.paceMin;
    const paceMax = seg.paceMax || seg.paceMin;
    const mid = (paceMin + paceMax) / 2;
    const timed = seg.durationSec && seg.durationSec > 0 && seg.durationSec <= MAX_TIMED_REP_SEC;
    const meters =
      seg.distanceM && seg.distanceM > 0
        ? seg.distanceM
        : timed && mid > 0
          ? Math.round((seg.durationSec! * 1000) / mid)
          : 0;
    if (meters <= 0) continue;

    // Group on the axis the rep will be matched on. A timed rep keys on its
    // duration and a distance rep on its length (rounded, so 400 and 402 are one
    // requirement of two, not two of one). Keying both on the estimated length
    // used to merge "60 s at 4:00" (~250 m) with "250 m at 4:00", and the merged
    // requirement then looked for the 250 m rep as a 60 s lap.
    // `sidesApart`: a warm-up written at the pace and length of a rep is not one more of that rep.
    const key = (timed
      ? `t-${seg.durationSec}-${paceMin}-${paceMax}`
      : `d-${Math.round(meters / 10)}-${paceMin}-${paceMax}`) + (sidesApart && isSideType(seg.type) ? '-side' : '');
    const existing = byKey.get(key);
    if (existing) {
      existing.needed++;
      continue;
    }
    const requirement: EffortRequirement = {
      label: seg.label,
      stepType: seg.type,
      distanceM: meters,
      ...(timed ? { durationSec: seg.durationSec! } : {}),
      matchBy: timed ? 'duration' : 'distance',
      paceMin,
      paceMax,
      needed: 1,
      attempted: 0,
      found: 0,
      paces: [],
      verifiable: false,
    };
    byKey.set(key, requirement);
    out.push(requirement);
  }
  return out;
}

/**
 * Look for the planned efforts among the laps, whatever order they came in.
 *
 * Each lap is spent at most once, on the requirement it fits best, so a single
 * fast kilometre can't satisfy six planned reps. Longest reps are claimed first:
 * a 1000 m lap is a plausible 800 m rep at ±20%, and letting the 800s take it
 * would leave the real 1000 unmatched.
 */
export function findPlannedEfforts(
  planned: PlannedSegment[],
  laps: Lap[],
  paceSec = DEFAULT_TOLERANCES.paceSec,
  /** Row 180: the warm-up and the cool-down take their own laps, and are not in the answer or in its counts. */
  workOnly = false,
): EffortReport {
  const apart = workOnly && hasWork(planned);
  const sought = effortRequirements(planned, apart);
  const requirements = apart ? sought.filter((r) => !isSideType(r.stepType ?? '')) : sought;
  const usable = laps.filter(l => l.distance > 0 && lapPace(l) != null);
  const medianLapM = median(usable.map(l => l.distance));
  const base: EffortReport = {
    verdict: 'unverifiable',
    requirements,
    neededTotal: 0,
    attemptedTotal: 0,
    foundTotal: 0,
    lapCount: laps.length,
    medianLapM,
    repeatPlan: planned.some(seg => (seg.repeatOf ?? 0) >= 2),
  };

  if (requirements.length === 0) return { ...base, reason: 'no_paced_plan' };
  // One lap is the whole run — the watch recorded no structure at all.
  if (usable.length < 2) return { ...base, reason: 'no_laps' };

  const spent = new Set<number>();
  // Of two the same length the rep chooses first, not the warm-up.
  const side = (r: EffortRequirement) => Number(apart && isSideType(r.stepType ?? ''));
  for (const requirement of [...sought].sort((a, b) => b.distanceM - a.distanceM || side(a) - side(b))) {
    // Match a timed rep on the clock and a measured rep on the tape. Both are the
    // same question — "is there a lap of about this size" — asked on the axis the
    // plan actually specified, so a rep run off pace still has the right size.
    const byDuration = requirement.matchBy === 'duration' && !!requirement.durationSec;
    const fits = byDuration
      ? (lap: Lap) => Math.abs(lap.duration - requirement.durationSec!)
          <= Math.max(requirement.durationSec! * EFFORT_DURATION_TOL, EFFORT_DURATION_FLOOR_SEC)
      : (lap: Lap) => Math.abs(lap.distance - requirement.distanceM) <= requirement.distanceM * EFFORT_DISTANCE_TOL;

    const candidates = usable
      .map((lap, index) => ({ lap, index, pace: lapPace(lap)! }))
      .filter(c => !spent.has(c.index) && fits(c.lap));
    // Verifiability is about SIZE alone: if no lap is anywhere near this long,
    // the laps can't show the rep at any pace, and that's not the athlete's fault.
    requirement.verifiable = candidates.length > 0;

    const inBand = (pace: number) =>
      pace >= requirement.paceMin - paceSec && pace <= requirement.paceMax + paceSec;
    const target = (requirement.paceMin + requirement.paceMax) / 2;

    const credited = candidates
      // Too slow to be this rep at all — that's the recovery jog, not a bad rep.
      .filter(c => c.pace <= requirement.paceMax * SLOW_REP_LIMIT)
      // Band first, then closest to its middle: the best evidence for the rep.
      .sort((a, b) => {
        const band = Number(inBand(b.pace)) - Number(inBand(a.pace));
        return band !== 0 ? band : Math.abs(a.pace - target) - Math.abs(b.pace - target);
      })
      .slice(0, requirement.needed)
      // Report them in the order they were actually run.
      .sort((a, b) => a.index - b.index);

    for (const c of credited) spent.add(c.index);
    requirement.attempted = credited.length;
    requirement.found = credited.filter(c => inBand(c.pace)).length;
    requirement.paces = credited.map(c => c.pace);
  }

  const verifiable = requirements.filter(r => r.verifiable);
  if (verifiable.length === 0) return { ...base, reason: 'laps_too_coarse' };

  const neededTotal = verifiable.reduce((sum, r) => sum + r.needed, 0);
  const attemptedTotal = verifiable.reduce((sum, r) => sum + r.attempted, 0);
  const foundTotal = verifiable.reduce((sum, r) => sum + r.found, 0);
  return {
    ...base,
    // 'missed' means no rep was run at all. Reps run off pace are 'partial' — the
    // work happened, and that's a different conversation from skipping it.
    verdict: attemptedTotal === 0 ? 'missed' : foundTotal >= neededTotal ? 'confirmed' : 'partial',
    neededTotal,
    attemptedTotal,
    foundTotal,
  };
}

/**
 * Align laps to planned steps positionally and grade each. Requires the lap count
 * to match the planned step count (Garmin auto-laps per step). If they don't line
 * up we return aligned:false with unknown verdicts — never a wrong color.
 */
/**
 * Grade a heart rate against a planned band, in the SAME vocabulary as pace so one
 * set of colours and one set of words serve both tables.
 *
 * The mapping is by effort, not by number: a heart rate ABOVE the band is 'faster'
 * (worked harder than asked) and below it is 'slower'. Read the status as "harder /
 * easier than prescribed" and it is true of both metrics.
 */
export function assessHr(actual: number | null, min?: number, max?: number, hrBpm = DEFAULT_HR_TOLERANCE_BPM): PaceStatus {
  if (actual == null || min == null || max == null) return 'unknown';
  if (actual > max + hrBpm) return 'faster';
  if (actual < min - hrBpm) return 'slower';
  return 'on_target';
}

/**
 * Turn a planned HR band into BPM. A band written in bpm is already there; a band
 * written in % needs the athlete's anchor, and when we don't hold one the honest
 * answer is null — see `SegmentVerdict.hrUngradedReason`.
 */
export function resolveHrBand(
  target: { kind: 'bpm' | 'pct'; min: number; max: number } | undefined,
  anchorBpm?: number | null
): { min: number; max: number } | null {
  if (!target) return null;
  if (target.kind === 'bpm') return { min: target.min, max: target.max };
  if (!anchorBpm || anchorBpm <= 0) return null;
  return {
    min: Math.round((target.min / 100) * anchorBpm),
    max: Math.round((target.max / 100) * anchorBpm),
  };
}

export interface MatchOptions {
  paceSec?: number;
  hrBpm?: number;
  /**
   * The athlete's HR anchor in bpm (max HR) — the only way a plan written in % can
   * be turned into a number to compare. Read from `athletes.max_hr_bpm`.
   *
   * Set for exactly ONE athlete as of 2026-09-18, and deliberately so. An anchor
   * taken from ordinary training peaks understates the real max, and understating it
   * is worse than not knowing: if the true max is 190 and we anchor on an observed
   * 175, then "75-80%" resolves to 131-140 instead of 142-152, and an honest effort
   * at 145 is graded "ran too hard" — confidently wrong, in the direction that tells
   * a trainee to slow down when they were right. So NULL stays NULL until a real
   * measurement exists (the academy intake test), and `no_anchor` says "we do not
   * know" out loud rather than printing a number nobody measured.
   *
   * The tell for a bad candidate is a wide gap between an athlete's peak and their
   * 95th percentile: 210-vs-168 across 586 runs is a strap dropout, not a heart.
   */
  hrAnchorBpm?: number | null;
  /** Row 180: the warm-up and the cool-down are shown and are not `graded`. */
  workOnly?: boolean;
  /** The lap of each step, when it was found out otherwise (plan-execution/session-laps.ts). A warm-up with none (-1) is not `graded`. */
  lapFor?: number[];
}

export const isRestType = (t: string) => t === 'rest' || t === 'recovery';

/**
 * Positional lap index per planned step, or null when the laps can't be aligned.
 * Exact count → identity. One/more laps short → skip only rest steps that close a
 * repeat block (next step is a different kind than the step before the rest, or
 * the plan ends), and only if that accounts for the gap exactly.
 */
export function alignLaps(planned: PlannedSegment[], laps: Lap[]): number[] | null {
  if (planned.length === 0) return null;
  if (laps.length === planned.length) return planned.map((_, i) => i);
  if (laps.length === 0 || laps.length > planned.length) return null;
  const skip = planned.map((p, i) => {
    if (!isRestType(p.type) || i === 0) return false;
    const prev = planned[i - 1];
    const next = planned[i + 1];
    return !next || next.type !== prev.type;
  });
  const skipped = skip.filter(Boolean).length;
  if (planned.length - skipped !== laps.length) return null;
  let li = 0;
  return planned.map((_, i) => (skip[i] ? -1 : li++));
}

export function matchLapsToSteps(
  planned: PlannedSegment[],
  laps: Lap[],
  paceSecOrOptions: number | MatchOptions = DEFAULT_TOLERANCES.paceSec
): SegmentReport {
  const opts: MatchOptions = typeof paceSecOrOptions === 'number'
    ? { paceSec: paceSecOrOptions }
    : paceSecOrOptions;
  const paceSec = opts.paceSec ?? DEFAULT_TOLERANCES.paceSec;
  const hrBpm = opts.hrBpm ?? DEFAULT_HR_TOLERANCE_BPM;

  // Which lap ran which planned step (-1 = none). Exact count lines up 1:1. A watch
  // running a repeat block does not record the rest after the LAST rep — it goes
  // straight to the next step — so 6×(800 + rest) between a warmup and cooldown is
  // 13 laps against 14 steps (F10). When dropping exactly those block-closing
  // rests makes the counts equal, align with them unmatched (shown, never scored),
  // rather than giving up on the whole session. Anything else still refuses to guess.
  const lapFor = opts.lapFor ?? alignLaps(planned, laps);
  const apart = !!opts.workOnly && hasWork(planned);
  const aligned = lapFor != null;

  const segments: SegmentVerdict[] = planned.map((p, i) => {
    const lap = lapFor && lapFor[i] >= 0 ? laps[lapFor[i]] : undefined;
    const actualPace = lap ? lapPace(lap) : null;
    const actualHr = lap?.averageHR ?? null;
    const hrBand = resolveHrBand(p.hrTarget, opts.hrAnchorBpm);

    // The verdict is decided on the metric the plan was written in. For an HR step
    // the pace is still reported — a mentor wants to see it — but it is not what
    // makes the step right or wrong.
    let status: PaceStatus = 'unknown';
    let hrUngradedReason: SegmentVerdict['hrUngradedReason'];
    if (lap && p.metric === 'pace') {
      status = assessPace(actualPace, p.paceMin, p.paceMax, paceSec);
    } else if (lap && p.metric === 'hr') {
      if (!hrBand) hrUngradedReason = 'no_anchor';
      else if (actualHr == null) hrUngradedReason = 'no_hr_data';
      else status = assessHr(actualHr, hrBand.min, hrBand.max, hrBpm);
    }

    return {
      index: p.index,
      type: p.type,
      label: p.label,
      plannedPaceMin: p.paceMin ?? null,
      plannedPaceMax: p.paceMax ?? null,
      actualPace,
      actualDistanceM: lap ? lap.distance : null,
      // A few seconds and metres before the watch moved on (an open warm-up step left
      // at 19 m, 10-23) is no rep: shown, never scored.
      status: lap && lap.distance < 50 && lap.duration < 30 ? 'unknown' : status,
      graded: p.graded && !(lap && lap.distance < 50 && lap.duration < 30) && !(apart && isSideType(p.type)) && !(opts.lapFor && !lap && isSideType(p.type)),
      metric: p.metric,
      plannedHrMin: hrBand?.min ?? null,
      plannedHrMax: hrBand?.max ?? null,
      actualHr,
      ...(hrUngradedReason ? { hrUngradedReason } : {}),
    };
  });

  // "Measured" means a verdict was reachable on the metric the plan named — so an
  // HR-written step counts here exactly as a pace-written one does. It is excluded
  // only when the HR band or the HR data was missing, which is what
  // `hrUngradedReason` records.
  const graded = segments.filter(s => s.graded || (s.metric === 'hr' && !s.hrUngradedReason && !(apart && isSideType(s.type))));
  return {
    aligned,
    segments,
    gradedCount: graded.length,
    onTargetCount: graded.filter(s => s.status === 'on_target').length,
    reason: aligned ? undefined
      : planned.length === 0 ? 'no planned steps'
      : laps.length === 0 ? 'no lap data (workout not run on watch as a structured workout)'
      : `lap count (${laps.length}) does not match planned steps (${planned.length})`,
  };
}
