import { ParsedWorkout, WorkoutStep } from '../ai/types';
import { GarminWorkout, GarminWorkoutStep, StoredPaceProfile } from './types';
import { formatPace, getPaceForZone, paceToMetersPerSecond } from './pace';
import { groupPaceText, noteHoldsPace, notesWithoutPace } from '../plans/group-pace-text';
import type { EarlierWords } from './watch-text';
import { asOnWatch } from '../plans/lap-waits';
import { suggestedName } from '../plans/plan-names';
import { hrTargetOf } from '../academy/segments';
import { watchRange, watchRangeKind } from '../academy/watch-range';

export interface ConvertOptions {
  // When true, pace steps also get a Garmin pace-zone TARGET (workoutTargetTypeId 6),
  // which makes the watch beep/vibrate when the runner drifts out of range. This is
  // the higher-touch "academy" model. When false/omitted, pace is info-only (the
  // pace shows as on-screen text via the description, with no alert) — the default
  // for regular club athletes.
  paceTarget?: boolean;
  /** The words as they were before WATCH_TEXT (./watch-text): only to compare with a workout that was sent with them. */
  text?: EarlierWords;
  /**
   * Put the coach's note in the workout's Notes. Only for a one-day session and a trainee's own week: the note of a
   * club week cannot be edited after the plan is read, and can hold the other packs' paces.
   */
  note?: boolean;
}

/** Garmin's Notes field holds 1024. */
const NOTE_MAX = 1000;

export const STEP_TYPE_MAP: Record<string, { stepTypeId: number; stepTypeKey: string }> = {
  warmup: { stepTypeId: 1, stepTypeKey: 'warmup' },
  cooldown: { stepTypeId: 2, stepTypeKey: 'cooldown' },
  interval: { stepTypeId: 3, stepTypeKey: 'interval' },
  active: { stepTypeId: 3, stepTypeKey: 'interval' },
  rest: { stepTypeId: 4, stepTypeKey: 'rest' },
  recovery: { stepTypeId: 4, stepTypeKey: 'recovery' },
};

export const END_CONDITION_MAP: Record<string, { conditionTypeId: number; conditionTypeKey: string }> = {
  time: { conditionTypeId: 2, conditionTypeKey: 'time' },
  distance: { conditionTypeId: 3, conditionTypeKey: 'distance' },
  open: { conditionTypeId: 1, conditionTypeKey: 'lap.button' },
};

/**
 * ONE RUNNING COUNTER FOR A WHOLE WORKOUT — see feedback ccc4e092.
 *
 * Both numbers have to be unique across the FLATTENED step list, including the
 * steps nested inside a repeat group, because that is the list Garmin Connect's
 * editor builds when it opens the workout. It used to restart at 1 inside every
 * repeat (`convertStep(s, …, i + 1)`), so a 6×400 workout shipped several steps
 * all claiming stepOrder 1 and none of them carrying a stepId at all. The watch
 * ran it fine — it reads the tree — but the editor keys its rows by those two
 * fields and PUT the mess straight back, which is the save that never worked.
 */
interface StepNumbering {
  order: number;
  id: number;
}

function convertStep(
  step: WorkoutStep,
  paceProfile: StoredPaceProfile,
  num: StepNumbering,
  opts: ConvertOptions = {},
  /** The enclosing repeat group's `stepId`, when this step is one of its children. */
  childStepId: number | null = null,
  inRepeat = false
): GarminWorkoutStep {
  const stepOrder = ++num.order;
  const stepId = ++num.id;

  if (step.repeatCount && step.repeatSteps) {
    return {
      type: 'RepeatGroupDTO',
      stepId,
      stepOrder,
      childStepId,
      stepType: { stepTypeId: 6, stepTypeKey: 'repeat' },
      endCondition: { conditionTypeId: 7, conditionTypeKey: 'iterations' },
      numberOfIterations: step.repeatCount,
      // Garmin's editor reads the iteration count off endConditionValue, not off
      // numberOfIterations, and shows an empty "repeat ? times" box without it —
      // which is a required field, so the save is refused.
      endConditionValue: step.repeatCount,
      smartRepeat: false,
      targetType: { workoutTargetTypeId: 1, workoutTargetTypeKey: 'no.target' },
      workoutSteps: step.repeatSteps.map((s) =>
        convertStep(s, paceProfile, num, opts, stepId, true)
      ),
    };
  }

  const garminStep: GarminWorkoutStep = {
    type: 'ExecutableStepDTO',
    stepId,
    stepOrder,
    childStepId,
    stepType: STEP_TYPE_MAP[step.type] || STEP_TYPE_MAP.active,
    endCondition: END_CONDITION_MAP[step.durationType] || END_CONDITION_MAP.open,
    targetType: { workoutTargetTypeId: 1, workoutTargetTypeKey: 'no.target' },
  };

  if (step.durationType === 'distance' && step.durationValue) {
    garminStep.endConditionValue = step.durationValue;
  } else if (step.durationType === 'time' && step.durationValue) {
    garminStep.endConditionValue = step.durationValue;
  }

  // The step description is what the watch DISPLAYS on-screen at each step (and
  // is read out by Garmin Audio Prompts on supported setups). Keep it concise —
  // pace + special cues like ג׳ל / שתייה. This is also the anchor for a future
  // "voice reminder to take a gel / drink water" feature: those cues already
  // live in the notes, so a step-transition audio cue can be built on top.
  //
  // By default we do NOT set a Garmin pace-zone target: a pace zone makes the watch
  // beep/vibrate whenever the runner drifts out of range, and Garmin has no "target
  // pace without alert". Instead we surface the target pace as info only, via this
  // description text (the step keeps the default 'no.target' set above).
  const description = watchStepText(step, paceProfile, opts.text);
  if (description) {
    garminStep.description = description;
  }

  // Academy model (opts.paceTarget): additionally attach a real pace-zone target so
  // the watch actively alerts when off-pace. targetValueOne = faster pace (higher
  // m/s), targetValueTwo = slower pace. We keep the description too, so the pace is
  // both enforced and shown.
  //
  // A single pace becomes the range of spec §3.8 (lib/academy/watch-range.ts): ±1.5% on
  // a work step, ±5% on an easy one — the "טווח בשעון 4:01–4:09" screen 4 prints. A real
  // range the coach wrote is sent as written.
  //
  // A step that carries only the slow end (targetPaceMaxPerKm, no min) is that one
  // pace, banded the same way: Garmin's pace.zone is a low/high pair and has no
  // "no slower than" form, so the lone bound is the only pace there is to centre on.
  // watchRange already reads it so; this branch used to key on the min alone and
  // send the step with no target at all.
  const singlePace = step.targetPaceMinPerKm || step.targetPaceMaxPerKm;
  if (opts.paceTarget && step.targetType === 'pace') {
    if (singlePace && singlePace > 0) {
      const range = watchRange(step, watchRangeKind(step, inRepeat));
      garminStep.targetType = { workoutTargetTypeId: 6, workoutTargetTypeKey: 'pace.zone' };
      garminStep.targetValueOne = paceToMetersPerSecond(range ? range.min : singlePace);
      if (range && range.max !== range.min) {
        garminStep.targetValueTwo = paceToMetersPerSecond(range.max);
      }
    } else if (step.targetZone) {
      const paceRange = getPaceForZone(step.targetZone, paceProfile);
      // No paces for this zone → leave the step on the no.target it was built
      // with. A pace zone here would have to be invented, and this branch's
      // whole purpose is to make the watch beep when the runner leaves the
      // range: an invented range means beeping at a runner for missing a pace
      // nobody set. Silence is the correct answer.
      if (paceRange) {
        garminStep.targetType = { workoutTargetTypeId: 6, workoutTargetTypeKey: 'pace.zone' };
        garminStep.targetValueOne = paceToMetersPerSecond(paceRange.min);
        garminStep.targetValueTwo = paceToMetersPerSecond(paceRange.max);
      }
    }
  }

  return garminStep;
}

// A human-readable pace label from the numeric fields / zone, e.g. "3:20" or
// "3:15-3:20". Used only as a fallback when the notes don't already carry a pace.
function buildPaceLabel(
  step: WorkoutStep,
  paceProfile: StoredPaceProfile
): string | undefined {
  if (step.targetType !== 'pace') return undefined;

  if (step.targetPaceMinPerKm) {
    const min = step.targetPaceMinPerKm;
    const max = step.targetPaceMaxPerKm;
    return max && max !== min ? `${formatPace(min)}-${formatPace(max)}` : formatPace(min);
  }
  // Only the slow end set: print it, so the watch shows the pace it is banding.
  if (step.targetPaceMaxPerKm && step.targetPaceMaxPerKm > 0) return formatPace(step.targetPaceMaxPerKm);

  if (step.targetZone) {
    const range = getPaceForZone(step.targetZone, paceProfile);
    // Undefined, not a placeholder: the label is what the watch prints on screen
    // mid-run, and a zone name with no paces behind it has nothing to print.
    if (range) return `${formatPace(range.min)}-${formatPace(range.max)}`;
  }

  return undefined;
}

/**
 * The effort a coach wrote with no pace, in the words the app shows it in (messages/he.json, zone*). Only these three:
 * easy, interval and sprint are also what the readers put on a step whose words they did not know ("5 ק״מ חזק", "6x1000").
 */
const EFFORT: Record<string, { word: string; said: RegExp }> = {
  tempo: { word: 'טמפו', said: /טמפו|tempo/i },
  threshold: { word: 'סף', said: /(?<![\u0590-\u05FF])[בהלומכ]{0,2}(?:סף|ספי)(?![\u0590-\u05FF])|threshold/i },
  marathon_pace: { word: 'קצב מרתון', said: /מרתו[ןנ]|marathon|\bmp\b/i },
};
const SAID_SECOND: Record<string, RegExp> = { threshold: /(?<![\u0590-\u05FF])[בהל]?סף(?![\u0590-\u05FF])|threshold/i, marathon_pace: /מרתון|marathon|\bmp\b/i };

const CLOCK = String.raw`(?<![\d:])(\d{1,2}:\d{2})(?![\d:])`;
/** A clock that can only be a pace: alone, after "קצב" or an effort's word, per km, a range, or with another pack's in brackets. */
const SURE_PACE = [
  String.raw`^(?:ב-?\s*)?${CLOCK}$`,
  String.raw`(?:קצב|(?<![\u0590-\u05FF])[בהלומכ]{0,2}סף|טמפו|מרתון|@|pace|threshold|tempo|mp)\s*:?\s*(?:של\s+)?(?:ב-?\s*)?${CLOCK}`,
  String.raw`${CLOCK}\s*(?:/\s*|ל-?\s*|per\s+)(?:ק["״']?מ|קילומטר|km)`,
  String.raw`${CLOCK}\s*[-–—]\s*\d{1,2}:\d{2}(?![\d:])(?!\s*(?:דק|מנוחה|התאוששות|הפסקה|הליכה|ג['׳]וג|בבוקר|בערב|בצהריים|rest|jog|walk|min))`,
  String.raw`${CLOCK}\s*\(+\s*\d{1,2}:\d{2}`,
].map((p) => new RegExp(p, 'i'));
/** Under 2:30 or over 10:00 a km is a time, not a pace. */
const saysPace = (notes: string) => SURE_PACE.some((p) => {
  const [m, s] = (p.exec(notes)?.[1] ?? '0:0').split(':').map(Number);
  return m * 60 + s >= 150 && m * 60 + s <= 600;
});

/**
 * "טמפו" on a running step that has no pace. Not on a warm-up or a rest, which the watch names itself. An effort typed in
 * words is stored as `no_target` with its zone: that one also gets the pack's range, where the pack has paces for this very
 * zone, and stands beside a note, once. Text only, never a target.
 */
function effortText(step: WorkoutStep, paceProfile: StoredPaceProfile, text?: EarlierWords): string | undefined {
  if (step.targetType === 'heart_rate' || (step.type !== 'active' && step.type !== 'interval')) return undefined;
  const effort = step.targetZone ? EFFORT[step.targetZone] : undefined;
  const notes = step.notes?.trim();
  if (!effort) return undefined;
  if (step.targetType !== 'no_target') return notes ? undefined : effort.word;
  // getPaceForZone answers a zone the pack has no paces for with its easy ones.
  const own = (paceProfile as Record<string, unknown> | null)?.[step.targetZone!] ? getPaceForZone(step.targetZone!, paceProfile) : null;
  const range = own && (own.min === own.max ? formatPace(own.min) : `${formatPace(own.min)}-${formatPace(own.max)}`);
  const said = (text === 'second' && SAID_SECOND[step.targetZone!]) || effort.said;
  return [notes && said.test(notes) ? null : effort.word, range].filter(Boolean).join(' ') || undefined;
}

/** "עד 70 דק׳" on a step written "50-70 דק׳": the watch counts to the near end alone. Not when the note says the range. */
function upToText(step: WorkoutStep): string | undefined {
  const max = step.durationMaxValue;
  if (step.durationType !== 'time' || !max || max <= (step.durationValue ?? 0)) return undefined;
  const [n, unit] = max % 60 ? [max, 'שנ׳'] : [max / 60, 'דק׳'];
  return new RegExp(`\\d\\s*[-–—]\\s*${n}(?![\\d:])`).test(step.notes ?? '') ? undefined : `עד ${n} ${unit}`;
}

// Guarantee the on-screen description carries the step's own pace. A note that holds it
// ("3:20 (3:30) ((3:40))") is kept as the coach wrote it. Any other note comes after the pace:
// a time in it can be a rest ("מנוחה 1:30") or the pace from before an edit, and the watch
// showed that alone. The note stays whole: nothing tells an old pace from a real time ("2:30 ל-500").
// A step with no pace in numbers has only its note to go by.
export function buildStepDescription(
  step: WorkoutStep,
  paceProfile: StoredPaceProfile,
  text?: EarlierWords
): string | undefined {
  const said = paceAndNote(step, paceProfile, text);
  const upTo = step.until ? `· ${step.until}` : text === 'before' ? undefined : upToText(step);
  return upTo ? [said, upTo].filter(Boolean).join(' ') : said;
}

function paceAndNote(
  step: WorkoutStep,
  paceProfile: StoredPaceProfile,
  text?: EarlierWords
): string | undefined {
  // A club week carries every pack's pace (lib/plans/watch-paces.ts): print those,
  // and keep the rest of the coach's note after them.
  if (step.groupPaces) {
    const mine = step.targetPaceMinPerKm ? { min: step.targetPaceMinPerKm, max: step.targetPaceMaxPerKm ?? step.targetPaceMinPerKm } : null;
    const rest = notesWithoutPace(step.notes, mine);
    return [groupPaceText(step.groupPaces), rest].filter(Boolean).join(' ');
  }
  const notes = step.notes?.trim();
  const effort = text === 'before' ? undefined : effortText(step, paceProfile, text);
  const label = buildPaceLabel(step, paceProfile) ?? effort;
  const min = step.targetPaceMinPerKm || step.targetPaceMaxPerKm;
  const mine = text !== 'before' && step.targetType === 'pace' && min ? { min, max: step.targetPaceMaxPerKm || min } : null;
  const notesHavePace = !!notes && (mine ? noteHoldsPace(notes, mine) : effort && text !== 'second' ? saysPace(notes) : /\d+:\d{2}/.test(notes));

  if (notes && notesHavePace) return notes; // normal Claude path — keep verbatim
  if (notes && label) return `${label} ${notes}`; // e.g. "3:20 ג׳ל"
  return notes || label || undefined; // whichever exists
}

/**
 * The heart rate the coach set, in words: "88-93% דופק", or "דופק 150-160" for a step written in
 * beats (over 100, lib/academy/segments hrTargetOf). Text only: a Garmin heart-rate target would
 * beep, and against zones the runner may never have set.
 */
export function heartRateText(step: WorkoutStep): string | null {
  const hr = step.targetType === 'heart_rate' ? hrTargetOf(step) : undefined;
  if (!hr) return null;
  const [lo, hi] = [step.targetHrMinPct!, step.targetHrMaxPct || step.targetHrMinPct!].sort((a, b) => a - b);
  const range = lo === hi ? `${lo}` : `${lo}-${hi}`;
  return hr.kind === 'pct' ? `${range}% דופק` : `דופק ${range}`;
}

/** Everything a Garmin step shows: the pace and the coach's note, then the heart rate unless the note already says it. */
export function watchStepText(step: WorkoutStep, paceProfile: StoredPaceProfile, words?: EarlierWords): string | undefined {
  const text = buildStepDescription(step, paceProfile, words);
  const hr = heartRateText(step);
  if (!hr) return text;
  const range = hr.replace(/[^\d-]/g, '');
  const said = (text ?? '').replace(/%|\s/g, '').replace(/[–—־]/g, '-').match(/\d+(-\d+)?/g)?.includes(range);
  return said ? text : [text, hr].filter(Boolean).join(' ');
}

/**
 * The name the staff approved, which the feed and the packs' pages show, or else the plan's own. An approved name with
 * a number in it ("10 × 1600") counts only while the steps still say it: an edit to 8 repeats leaves the name as it was.
 */
export function watchName(workout: ParsedWorkout, text?: EarlierWords): string {
  const approved = text === 'before' ? undefined : workout.workoutName?.trim();
  return approved && (!/\d/.test(approved) || approved === suggestedName(workout)) ? approved : workout.name;
}

export function convertToGarminWorkout(
  workout: ParsedWorkout,
  paceProfile: StoredPaceProfile,
  opts: ConvertOptions = {}
): GarminWorkout {
  // One counter for the whole workout, handed down through the repeat groups, so
  // stepOrder/stepId are unique across every step Garmin will render.
  const num: StepNumbering = { order: 0, id: 0 };
  const workoutSteps: GarminWorkoutStep[] = asOnWatch(workout, !!opts.text).steps.map((step) =>
    convertStep(step, paceProfile, num, opts)
  );

  return {
    workoutName: watchName(workout, opts.text),
    // The workout Notes on Garmin: the coach's note to the runners, where it is asked for (opts.note). With none, our own
    // line: without any the garmin-connect library stamps "Added by garmin-connect for Node.js". Nothing reads it back.
    description: (opts.note && opts.text !== 'before' && workout.description?.trim().slice(0, NOTE_MAX)) || 'Added by Madregot app',
    sportType: { sportTypeId: 1, sportTypeKey: 'running' },
    workoutSegments: [
      {
        segmentOrder: 1,
        sportType: { sportTypeId: 1, sportTypeKey: 'running' },
        workoutSteps,
      },
    ],
  };
}
