/**
 * A workout written for ONE trainee, as the workout library may keep it: its structure only.
 *
 * The staff's library is shared, so nothing in it may say who the workout was for. The copy is
 * built from an allow-list, never by removing fields from the original: a field added to
 * WorkoutStep later stays out until somebody puts it in here.
 *
 *   kept     the order of the steps, their type, distance or time, repeats, and a named effort
 *            ("tempo"), which is the same word for everybody
 *   left out the name the coach gave it, the description, every note, paces, heart rate, and
 *            the plan it came from
 *
 * When the structure alone does not say the workout (a work step with no length, whose words are
 * only in its note), there is no copy: `personalWorkout` answers null and nothing is saved.
 *
 * Pure.
 */
import { createHash } from 'node:crypto';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { fromLibrarySteps, minutesInNote, structureName } from '@/lib/academy/book-steps';
import { ZONE_INTENSITY, type LibraryStep } from '@/lib/academy/library';
import { isDraftZone } from '@/lib/academy/library-draft';

const STEP_TYPES: ReadonlySet<string> = new Set(['warmup', 'interval', 'rest', 'recovery', 'cooldown', 'active']);
/** structureName's answer when it recognises nothing. */
const NO_NAME = 'אימון';

const positive = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

function cleanStep(step: WorkoutStep, index: number): WorkoutStep | null {
  if (!step || typeof step !== 'object' || !STEP_TYPES.has(step.type)) return null;
  const base = { order: index + 1, type: step.type, targetType: 'no_target' as const };
  const zone = isDraftZone(step.targetZone) ? { targetZone: step.targetZone } : {};
  const count = positive(step.repeatCount);
  if (step.repeatSteps?.length) {
    const inner = cleanSteps(step.repeatSteps);
    if (!inner || !count) return null;
    return { ...base, durationType: 'open', ...zone, repeatCount: count, repeatSteps: inner };
  }
  const repeats = count && count > 1 ? { repeatCount: count } : {};
  const value = positive(step.durationValue);
  if (value && (step.durationType === 'distance' || step.durationType === 'time')) {
    const max = step.durationType === 'time' ? positive(step.durationMaxValue) : null;
    return { ...base, durationType: step.durationType, durationValue: value, ...(max && max > value ? { durationMaxValue: max } : {}), ...zone, ...repeats };
  }
  // The length is only in the words. The number may go in, the words may not.
  const seconds = minutesInNote(step.notes);
  if (seconds) return { ...base, durationType: 'time', durationValue: seconds, ...zone, ...repeats };
  // A warm-up or a rest "until ready" is whole without a length; the work is not.
  if (step.type === 'active' || step.type === 'interval') return null;
  return { ...base, durationType: 'open', ...zone, ...repeats };
}

/** The steps with nothing but structure in them, or null when that would not be the workout. */
export function cleanSteps(steps: unknown): WorkoutStep[] | null {
  if (!Array.isArray(steps) || steps.length === 0) return null;
  const out = steps.map(cleanStep);
  return out.every((s): s is WorkoutStep => s !== null) ? out : null;
}

type Shape = [string, string, number, number, number, string, Shape[]];
const shapeOf = (steps: WorkoutStep[]): Shape[] => steps.map((s) => [
  s.type, s.durationType, s.durationValue ?? 0, s.durationMaxValue ?? 0, s.repeatCount ?? 0, s.targetZone ?? '', shapeOf(s.repeatSteps ?? []),
]);

/**
 * The key of a structure: the same for every trainee, for every pace, and for the club workout a
 * trainee's one was copied from. Null when the steps have no clean copy.
 */
export function structureFingerprint(steps: unknown): string | null {
  const clean = cleanSteps(steps);
  return clean ? createHash('sha256').update(JSON.stringify({ structure: shapeOf(clean) })).digest('hex') : null;
}

/** For the name only: the named effort's usual intensity, so "20 min tempo" is called that. */
const withIntensity = (steps: WorkoutStep[]): LibraryStep[] => steps.map((s) => ({
  ...s,
  ...(s.targetZone && ZONE_INTENSITY[s.targetZone] ? { targetType: 'pace', intensity: ZONE_INTENSITY[s.targetZone] } : {}),
  ...(s.repeatSteps ? { repeatSteps: withIntensity(s.repeatSteps) } : {}),
})) as LibraryStep[];

const lengthText = (s: WorkoutStep): string | null => {
  const v = s.durationValue;
  if (!v || s.durationType === 'open') return null;
  if (s.durationType === 'distance') return v < 1000 ? `${v} מ׳` : `${Math.round(v / 100) / 10} ק״מ`;
  return v < 60 || v % 60 ? `${v} שנ׳` : `${v / 60} דק׳`;
};

/** "3 × (2 × 2 ק״מ)": the sets the book's form cannot hold, by their first working step. */
function setsText(s: WorkoutStep): string | null {
  const inner = s.repeatSteps?.find((x) => x.type !== 'rest' && x.type !== 'recovery');
  const what = inner ? (inner.repeatCount ? setsText(inner) : lengthText(inner)) : lengthText(s);
  if (!what) return null;
  return `${s.repeatCount} × ${inner?.repeatCount ? `(${what})` : what}`;
}

function nameOf(steps: WorkoutStep[]): string | null {
  // The book's form has no "N times" without its inner steps.
  const book = steps.some((s) => s.repeatCount && !s.repeatSteps) ? null : fromLibrarySteps(withIntensity(steps));
  const name = book ? structureName(book) : '';
  if (name && name !== NO_NAME) {
    // structureName calls a run with no effort "easy". Here the effort may have been in the paces that were left out.
    return steps.some((s) => s.targetZone) ? name : name.replace(/ קל$/, '');
  }
  const sets = steps.find((s) => s.repeatCount);
  return sets ? setsText(sets) : null;
}

/** A trainee's workout with its structure only, named by that structure; null = do not save it. */
export function personalWorkout(w: ParsedWorkout): ParsedWorkout | null {
  const steps = cleanSteps(w?.steps);
  if (!steps) return null;
  const name = nameOf(steps);
  // dayOfWeek is the type's own requirement; the library drops it from the stored copy.
  return name ? { dayOfWeek: 0, name, workoutName: name, steps } : null;
}
