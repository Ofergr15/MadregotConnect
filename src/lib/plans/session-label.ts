import type { ParsedWorkout } from '@/lib/ai/types';
import { byPlace, dayRank } from './day-order';

/**
 * How a day's session should be labelled when the day holds more than one.
 *
 * `null` for an ordinary single-session day — the label is noise there, the day
 * name already says everything. Only the discriminator lives here: the two
 * places that render it (the week grid and the day card) each own their own
 * `useTranslations` namespace, and next-intl types the key, so handing a raw
 * string key across a helper boundary buys nothing.
 */
export function sessionKind(workout: ParsedWorkout): 'morning' | 'evening' | 'part' | null {
  if ((workout.partCount ?? 1) <= 1) return null;
  if (workout.partKind === 'morning') return 'morning';
  if (workout.partKind === 'evening') return 'evening';
  return 'part';
}

/**
 * Which one of its day a workout is, for a label (1 = the first). Not `partIndex`: that number is part of the workout's key, and
 * a day of two can have the parts 1 and 3. `all`: the week or the day it is in; without it, never more than the day has.
 */
export function placeInDay(workout: ParsedWorkout, all?: readonly ParsedWorkout[]): number {
  const part = workout.partIndex ?? 1;
  const day = (all ?? []).filter((w) => w.dayOfWeek === workout.dayOfWeek);
  if (day.length >= (workout.partCount ?? 1) && day.some((w) => (w.partIndex ?? 1) === part)) return 1 + day.filter((w) => byPlace(w, workout) < 0).length;
  return Math.min(dayRank(workout), workout.partCount ?? part);
}
