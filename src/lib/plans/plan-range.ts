import type { ParsedWorkout } from '@/lib/ai/types';

/**
 * A day the coach wrote as a RANGE ("8–13 ק״מ", "40–60 דק׳"; item 134): inside it is the plan done, below its
 * low end is short, above its top is over. The range already is the room the coach gave, so its ends get only
 * what a GPS can be off by. A single number, and a range that is only our estimate from time and pace, are
 * not this: they keep the ± tolerance they always had.
 */
export const RANGE_SLACK = 0.03;

/** The range the coach wrote, km, low end first; null when there is none or it is one number. */
export function writtenKmRange(w: Pick<ParsedWorkout, 'distanceMinKm' | 'distanceMaxKm'>): { min: number; max: number } | null {
  const a = Number(w.distanceMinKm), b = Number(w.distanceMaxKm);
  if (!(a > 0) || !(b > 0) || a === b) return null;
  return { min: Math.min(a, b), max: Math.max(a, b) };
}

/** What was run against a written range, in the range's own unit. */
export function againstRange(actual: number, min: number, max: number): 'under' | 'on_target' | 'over' {
  if (actual < min * (1 - RANGE_SLACK)) return 'under';
  return actual > max * (1 + RANGE_SLACK) ? 'over' : 'on_target';
}

/**
 * How much of a written range was run, 1 = all of it: below it, of its low end (7 km of "8–13" is 0.88);
 * inside it, 1; above it, of its top. Never of the middle, which nobody asked for.
 */
export function shareOfRange(actual: number, min: number, max: number): number {
  const side = againstRange(actual, min, max);
  return side === 'on_target' ? 1 : actual / (side === 'under' ? min : max);
}
