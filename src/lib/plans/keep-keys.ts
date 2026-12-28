import type { ParsedWorkout } from '@/lib/ai/types';
import { contentVersion } from '@/lib/plan-builder/week-version';
import { readAgain } from '@/lib/plan-builder/copied-parts';
import { normalizeWorkoutParts } from './normalize-plan';

/**
 * A workout's number is part of the key by which the watch and the run know it. A day that comes with a number missing, or with one
 * number twice, is numbered again in the order it came in (normalize-plan.ts). So a morning workout put before one that is saved
 * took its number, the saved one got a new key, and it went to the watches again. Here a saved workout of such a day keeps the
 * number and the kind it has, whoever saves (the website, an older app), and the new one gets a free number.
 *
 * Only a day that would give a saved workout another key is touched. Any other day, and one whose numbers all came and differ, stays
 * exactly as it came.
 */
const PACKS = ['group1', 'group2', 'group3'] as const;
type Lists = Partial<Record<(typeof PACKS)[number], { workouts?: ParsedWorkout[] }>> & { workouts?: ParsedWorkout[] };
const listsOf = (week: unknown): Array<[(typeof PACKS)[number] | null, ParsedWorkout[]]> => {
  const w = week as Lists | null | undefined;
  if (Array.isArray(w?.workouts)) return [[null, w.workouts]];
  return PACKS.flatMap((p) => { const list = w?.[p]?.workouts; return Array.isArray(list) ? [[p, list] as [typeof p, ParsedWorkout[]]] : []; });
};
/** The list a pack is saved over: its own, or the one list of everybody. */
const savedList = (week: unknown, pack: (typeof PACKS)[number] | null): ParsedWorkout[] => {
  const all = listsOf(week);
  return (all.find(([p]) => p === pack) ?? all[0])?.[1] ?? [];
};

/** Normalizing would number this day by its order (the same rule as normalizeWorkoutParts). */
const isNumberedAgain = (day: ParsedWorkout[]) =>
  !day.every((w) => typeof w.partIndex === 'number' && w.partIndex > 0) || new Set(day.map((w) => w.partIndex)).size !== day.length;
const daysOf = (list: ParsedWorkout[]) => [...new Set(list.map((w) => w.dayOfWeek))].filter((d) => isNumberedAgain(list.filter((w) => w.dayOfWeek === d)));

/** Is there such a day at all? What is saved is read only then. */
export const hasDayWithoutNumbers = (week: unknown): boolean => listsOf(week).some(([, list]) => list.every(Boolean) && daysOf(list).length > 0);

const nameOf = (w: ParsedWorkout) => (w.name ?? '').trim();

/** What a day lost and gained in one save: a new workout would get this number of one that was taken out. */
type Taken = (day: number, part: number) => boolean;
export const numberKey = (day: number, part: number) => `day-${day}-part-${part}`;

function keepList(list: ParsedWorkout[], saved: ParsedWorkout[][], topOf: (day: number) => number, wasRun: Taken): ParsedWorkout[] {
  const days = daysOf(list);
  if (!days.length) return list;
  const now = normalizeWorkoutParts({ workouts: list }).workouts;
  const was = saved.map((s) => normalizeWorkoutParts({ workouts: s.filter(Boolean) }).workouts.filter((w) => w.steps?.length)); // a rest row has a number too
  const next = [...list];
  for (const day of days) {
    const at = list.flatMap((w, i) => (w.dayOfWeek === day ? [i] : []));
    // Who has each number: by the first of the weeks that has it.
    const holders = new Map<number, ParsedWorkout>();
    for (const week of was) for (const w of week) if (w.dayOfWeek === day && !holders.has(w.partIndex!)) holders.set(w.partIndex!, w);
    if (!holders.size) continue;

    // The untouched one first, then the edited: by the key it still carries, by its name, by what is run in it. Each number once.
    const same = new Map<number, ParsedWorkout>();
    const passes: Array<(i: number, h: ParsedWorkout) => boolean> = [
      (i, h) => list[i].workoutKey === h.workoutKey && contentVersion(now[i]) === contentVersion(h),
      (i, h) => contentVersion(now[i]) === contentVersion(h),
      (i, h) => !!list[i].workoutKey && list[i].workoutKey === h.workoutKey,
      (i, h) => !!nameOf(now[i]) && nameOf(now[i]) === nameOf(h),
      (i, h) => readAgain(h, now[i]) !== null,
    ];
    for (const is of passes) for (const i of at) {
      if (same.has(i) || !list[i].steps?.length) continue;
      const hit = [...holders].find(([, h]) => is(i, h));
      if (hit) { same.set(i, hit[1]); holders.delete(hit[0]); }
    }
    const kind = (i: number) => list[i].partKind ?? same.get(i)?.partKind;
    // The kind is read from how many the day has, so one that came without it is read as another kind on every save, not only on the
    // one that changed the count. A name that says "evening" now is the coach's own.
    const moves = [...same].some(([i, h]) => !list[i].originalKey && (now[i].partIndex !== h.partIndex || (nameOf(now[i]) === nameOf(h) && now[i].partKind !== kind(i))));
    // What is left in `holders` was taken out. One that was run keeps its number, or its run would be graded by the new workout.
    const takes = !moves && at.filter((i) => !same.has(i) && list[i].steps?.length && holders.has(now[i].partIndex!) && wasRun(day, now[i].partIndex!)).length > 0;
    if (!moves && !takes) continue;

    let last = Math.max(topOf(day), ...[...same.values()].map((h) => h.partIndex!));
    const part = new Map(at.map((i) => [i, same.get(i)?.partIndex ?? ++last]));
    // The day is still shown in the order it came in.
    const agrees = at.every((i, k) => !k || part.get(at[k - 1])! < part.get(i)!);
    at.forEach((i, k) => {
      const { dayPlace: _place, workoutKey: _key, ...w } = list[i];
      const n = part.get(i)!, kept = kind(i);
      next[i] = { ...w, partIndex: n, ...(kept ? { partKind: kept } : {}), ...(agrees ? {} : { dayPlace: { day, part: n, place: k + 1 } }) };
    });
  }
  return next.some((w, i) => w !== list[i]) ? next : list;
}

/**
 * `incoming` as it was sent, with the numbers of the workouts that are saved in `saved` (first what is out, then a draft of it).
 * `used`: day → the highest number a workout of it ever had, so that a new one does not take the number of one that was taken out.
 * `ran`: the numbers (numberKey) of the workouts that were taken out and have a run. A new one does not take those either.
 * The very same object when no saved workout would get another key. Pure.
 */
export function keepSavedKeys<T>(saved: unknown[], incoming: T, used?: ReadonlyMap<number, number> | null, ran?: ReadonlySet<string>): T {
  return keepAll(saved, incoming, used, (day, part) => !!ran?.has(numberKey(day, part)));
}

/** The numbers that a new workout would get from one taken out in the same save. Empty for every other day: only for these is it read who ran. Pure. */
export function lostNumbers(saved: unknown[], incoming: unknown): string[] {
  const lost = new Set<string>();
  keepAll(saved, incoming, null, (day, part) => { lost.add(numberKey(day, part)); return false; });
  return [...lost];
}

/** Is there anything here that keptKeys (plan-builder/server.ts) has to read for? Pure. */
export const keysMayMove = (saved: unknown[], incoming: unknown): boolean => keepSavedKeys(saved, incoming) !== incoming || lostNumbers(saved, incoming).length > 0;

function keepAll<T>(saved: unknown[], incoming: T, used: ReadonlyMap<number, number> | null | undefined, wasRun: Taken): T {
  if (!hasDayWithoutNumbers(incoming)) return incoming;
  const weeks = saved.filter(Boolean);
  if (!weeks.length) return incoming;
  // One number for all the packs.
  const everyone = [...weeks, incoming].flatMap((w) => listsOf(w).flatMap(([, list]) => list));
  const topOf = (day: number) => Math.max(used?.get(day) ?? 0, ...everyone.filter((w) => w?.dayOfWeek === day).map((w) => (typeof w.partIndex === 'number' ? w.partIndex : 1)));
  let out = incoming as unknown as Lists;
  for (const [pack, list] of listsOf(incoming)) {
    const kept = keepList(list, weeks.map((w) => savedList(w, pack)), topOf, wasRun);
    if (kept !== list) out = pack ? { ...out, [pack]: { ...out[pack], workouts: kept } } : { ...out, workouts: kept };
  }
  return out as unknown as T;
}
