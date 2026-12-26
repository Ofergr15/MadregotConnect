import type { ParsedWeeklyPlan, ParsedWorkout } from '@/lib/ai/types';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { workoutsOf } from '@/lib/plans/week-guard';
import { contentVersion } from './week-version';

const partOf = (w: ParsedWorkout) => Number(/^day-\d-part-(\d+)/.exec(w.workoutKey ?? '')?.[1] ?? w.partIndex ?? 1);
const hasSteps = (w: ParsedWorkout) => !!w.steps?.length;

/**
 * A week made of other workouts (last week's), put over one that was out: its part numbers are those of the week it came from, and
 * a number is part of the key by which a watch and a run are known. So on a day of `used` (day → the highest number a workout of it
 * ever had, ./last-parts), a copied workout does not take a number that was used, unless it is that very workout:
 *   · the same content as the one that had a number there last (`out`, newest first) → that one's number and kind, so its key;
 *   · else a number above every used one, in the order of the day.
 * A day that used none, and a day in which nothing has to change, stays exactly as it came. A row with no steps (rest) is not sent
 * and used none. Pure.
 */
export function freeCopiedParts(copied: ParsedWeeklyPlan, out: unknown[], used: ReadonlyMap<number, number>): ParsedWeeklyPlan {
  const list = copied.workouts;
  const now = workoutsOf(normalizeParsedWorkouts({ workouts: list }));
  const weeks = out.map((week) => {
    const w = normalizeParsedWorkouts(week) as { workouts?: unknown; group1?: unknown } | null;
    return workoutsOf(Array.isArray(w?.workouts) ? w : w?.group1).filter(hasSteps);
  });
  const next = [...list];
  for (const [day, top] of used) {
    const at = list.flatMap((w, i) => (w.dayOfWeek === day ? [i] : []));
    const runs = at.filter((i) => hasSteps(list[i]));
    if (!top || !runs.length) continue;

    // Who had each number last.
    const holders = new Map<number, ParsedWorkout>();
    for (const week of weeks) for (const w of week) if (w.dayOfWeek === day && partOf(w) <= top && !holders.has(partOf(w))) holders.set(partOf(w), w);

    const part = new Map<number, number>();
    const same = new Map<number, ParsedWorkout>();
    const keep = (i: number, n: number | undefined) => {
      const holder = n === undefined ? undefined : holders.get(n);
      if (!holder || same.has(i) || contentVersion(holder) !== contentVersion(now[i])) return;
      holders.delete(n!);
      same.set(i, holder);
      part.set(i, n!);
    };
    for (const i of runs) keep(i, partOf(now[i]));
    for (const i of runs) for (const n of [...holders.keys()].sort((a, b) => a - b)) keep(i, n);

    const others = runs.filter((i) => !same.has(i));
    if (others.every((i) => partOf(now[i]) > top)) for (const i of others) part.set(i, partOf(now[i]));
    else others.forEach((i, n) => part.set(i, top + 1 + n));
    // A row of rest only has to have a number of its own.
    let last = Math.max(top, ...part.values());
    for (const i of at) if (!part.has(i)) part.set(i, [...part.values()].includes(partOf(now[i])) ? ++last : partOf(now[i]));

    const kind = (i: number) => same.get(i)?.partKind ?? now[i].partKind;
    if (at.every((i) => part.get(i) === partOf(now[i]) && kind(i) === now[i].partKind)) continue;
    for (const i of at) {
      if (part.get(i) === list[i].partIndex && part.get(i) === partOf(now[i]) && kind(i) === now[i].partKind) continue;
      const { workoutKey: _key, originalKey: _was, ...w } = list[i];
      next[i] = { ...w, partIndex: part.get(i), ...(same.has(i) ? { partKind: kind(i) } : {}) };
    }
  }
  return next.some((w, i) => w !== list[i]) ? { ...copied, workouts: next } : copied;
}
