// The starting "אימון חשוב" marks of a NEW or newly read week. Pure: the plan entry and the program import both use it.
import type { ParsedWorkout } from '@/lib/ai/types';
import { markChosen, presetMark } from './marked-workout';
import { normalizeWorkoutParts } from './normalize-plan';
import { classifyWorkout } from './session-summary';

/** The day's session that is run together: on a group day, its first workout that is not optional. */
export function isTogether(workouts: ParsedWorkout[], index: number, teamDays: number[]): boolean {
  const w = workouts[index];
  return !!w && teamDays.includes(w.dayOfWeek) && workouts.findIndex((x) => x.dayOfWeek === w.dayOfWeek && !x.optional && !!x.steps?.length) === index;
}

const same = (w: ParsedWorkout) => JSON.stringify([(w.name ?? '').trim(), w.workoutName ?? null, w.description || null, w.steps ?? [], w.optional === true]);

/** The coach's marks of `before` on the same workouts of `now`, by the rules of ./carry-mark.ts (which hashes with node's crypto, so a page can't use it). */
function carried(before: ParsedWorkout[], now: ParsedWorkout[]): ParsedWorkout[] {
  if (!before.some(markChosen)) return now;
  const was = normalizeWorkoutParts({ workouts: before }).workouts, is = normalizeWorkoutParts({ workouts: now }).workouts;
  const kind = (w: ParsedWorkout) => classifyWorkout({ ...w, steps: w.steps ?? [] });
  const from = new Map<number, ParsedWorkout>();
  // The untouched ones first, then the edited (the same place in the day, and its name or kind), then one that only moved.
  const passes: Array<(a: ParsedWorkout, b: ParsedWorkout) => boolean> = [
    (a, b) => a.dayOfWeek === b.dayOfWeek && same(a) === same(b),
    (a, b) => a.workoutKey === b.workoutKey && ((a.name ?? '').trim() === (b.name ?? '').trim() || kind(a) === kind(b)),
    (a, b) => same(a) === same(b),
  ];
  for (const fits of passes) is.forEach((w, i) => {
    if (from.has(i)) return;
    const old = was.find((x) => ![...from.values()].includes(x) && fits(w, x));
    if (old) from.set(i, old);
  });
  return now.map((w, i) => {
    const old = from.get(i);
    return !markChosen(w) && markChosen(old) ? { ...w, important: old.important } : w;
  });
}

/**
 * Each workout with an explicit mark for the coach to change. `before` is the same week as it stood until this reading:
 * a workout that is still there keeps the coach's choice, and only the rest get a starting one. Never for a saved week.
 */
export function withPresetMarks(workouts: ParsedWorkout[], teamDays: number[], before?: ParsedWorkout[] | null): ParsedWorkout[] {
  const kept = before?.length ? carried(before, workouts) : workouts;
  return kept.map((w, i) => (markChosen(w) ? w : { ...w, important: presetMark(w, { together: isTogether(kept, i, teamDays) }) }));
}
