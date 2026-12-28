import type { ParsedWorkout } from '@/lib/ai/types';

type Placed = Partial<Pick<ParsedWorkout, 'partIndex' | 'dayPlace'>> & { dayOfWeek?: number };

/**
 * Where a workout stands in its day. Not `partIndex`: that number is part of the workout's key, so it stays with the workout when
 * another one is put before it. `dayPlace` says the place, and only for the day and the number it was written for: a workout that was
 * moved to another day or numbered again since (also by an app that doesn't know the field) goes by its number, as one with none does.
 */
export function dayRank(w: Placed): number {
  const p = w.dayPlace, part = w.partIndex ?? 1;
  return p && p.day === w.dayOfWeek && p.part === part && p.place > 0 ? p.place : part;
}

/** The order in which the workouts of one day are shown. */
export const byPlace = (a: Placed, b: Placed): number => dayRank(a) - dayRank(b) || (a.partIndex ?? 1) - (b.partIndex ?? 1);

/** The order in which the workouts of a week are shown. */
export const byDayAndPlace = (a: Placed, b: Placed): number => (a.dayOfWeek ?? 9) - (b.dayOfWeek ?? 9) || byPlace(a, b);
