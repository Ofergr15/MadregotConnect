import type { ParsedWorkout } from '@/lib/ai/types';
import { bodyRev } from './draft-version';

/**
 * WHAT A SCREEN BELIEVES IS ON A TRAINEE'S DAYS, for a write that replaces them.
 *
 * A GET gives a short version of each workout; the screen sends them back with the save, and a day that holds
 * something else by then is not written over. The names alone missed a workout whose steps or note another coach
 * changed. The strings mean nothing to a screen. Pure: the caller reads the week, and a read that failed must
 * throw there, it is never "nothing changed".
 */

/**
 * Of one workout: what its coach would lose. Not what normalizing derives (keys, expected distance): that moves
 * with the other days of the week.
 */
export const workoutVersion = (w: ParsedWorkout): string => bodyRev({
  name: (w.name ?? '').trim(),
  title: w.workoutName ?? null,
  note: w.description || null,
  steps: w.steps ?? [],
  km: [w.distanceMinKm ?? null, w.distanceMaxKm ?? null],
  optional: w.optional === true,
}).slice(0, 12);

/** Of one day's workouts, in the order they are given. */
export const versionsOf = (workouts: ParsedWorkout[]): string[] => workouts.map(workoutVersion);

/** The same workouts, in any order. */
export const sameVersions = (a: string[], b: string[]): boolean => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

const DAYS = [0, 1, 2, 3, 4, 5, 6];
const dayOf = (workouts: ParsedWorkout[], d: number): string => versionsOf(workouts.filter((w) => w.dayOfWeek === d)).sort().join('+');

/** Of a whole week, day by day: `2:ab12…,4:cd34…+ef56…`. '' = nothing in it. */
export const weekVersionOf = (workouts: ParsedWorkout[]): string =>
  DAYS.flatMap((d) => { const v = dayOf(workouts, d); return v ? [`${d}:${v}`] : []; }).join(',');

/** Is this one of ours? Anything else names no day, and a day the coach took out would read as never touched. */
export const isWeekVersion = (v: unknown): v is string =>
  typeof v === 'string' && /^(?:[0-6]:[0-9a-f]+(?:\+[0-9a-f]+)*(?:,(?!$)|$))*$/.test(v);

const daysOf = (version: string) => new Map(version.split(',').filter(Boolean).map((part) => {
  const at = part.indexOf(':');
  return [Number(part.slice(0, at)), part.slice(at + 1)] as const;
}));

/**
 * The days a save would write over that are not what its screen saw (`seen`, a `weekVersionOf`), of the days in `open`.
 * A day that already holds what the save writes is not one of them: that is the same save, sent again.
 */
export function changedDays(seen: string, now: ParsedWorkout[], writing: ParsedWorkout[], open: ReadonlySet<number>): number[] {
  const was = daysOf(seen);
  return DAYS.filter((d) => {
    const cur = dayOf(now, d);
    return open.has(d) && cur !== (was.get(d) ?? '') && cur !== dayOf(writing, d);
  });
}

/**
 * A draft that was begun on the week `seen` and goes out on the week as it is `now`. A day the draft did not touch
 * (`kept`) is taken as it is now; a day it did touch and somebody else changed too is `changed`, and is for a person to decide.
 */
export function joinDraft(seen: string, now: ParsedWorkout[], draft: ParsedWorkout[]): { kept: number[]; changed: number[] } {
  const was = daysOf(seen);
  const moved = changedDays(seen, now, draft, new Set(DAYS));
  const untouched = (d: number) => dayOf(draft, d) === (was.get(d) ?? '');
  return { kept: moved.filter(untouched), changed: moved.filter((d) => !untouched(d)) };
}

/** The days that differ between two weeks. */
export const daysApart = (a: ParsedWorkout[], b: ParsedWorkout[]): number[] => DAYS.filter((d) => dayOf(a, d) !== dayOf(b, d));

/**
 * A save from a page that read the week `saw`, over a draft that was begun on a newer one (`seen`): the days that changed
 * between the two, where the save would put something that is neither the newer day nor what the draft holds already.
 * Which of the two is older can't be told from them; a page that is newer than the draft is stopped the same way.
 * `told`: days a stopped publish named to this person, who may write their own day there; the old day, never touched on that page, is still named.
 */
export function olderPageDays(saw: string, seen: string, draft: ParsedWorkout[], writing: ParsedWorkout[], told: number[]): number[] {
  const was = daysOf(saw), newer = daysOf(seen);
  return daysApart(draft, writing).filter((d) => {
    const old = was.get(d) ?? '', now = newer.get(d) ?? '', mine = dayOf(writing, d);
    return old !== now && mine !== now && !(told.includes(d) && mine !== old);
  });
}

/** `seen`, once its coach was told about these days: they are as they are `now`, and the other days as they were. */
export function toldOf(seen: string, now: ParsedWorkout[], days: number[]): string {
  const was = daysOf(seen);
  for (const d of days) was.set(d, dayOf(now, d));
  return DAYS.flatMap((d) => (was.get(d) ? [`${d}:${was.get(d)}`] : [])).join(',');
}

/**
 * `seen` without the days that are gone only because a week that was taken back was cleared for a new day: nobody took
 * them out, so a draft that still has them keeps them. `week`: what was cleared; `since`: the weeks sent after it. A day
 * that was sent again as the draft saw it, and is gone, was taken out by somebody.
 */
export function withoutCleared(seen: string, now: ParsedWorkout[], cleared: Array<{ week: string; since: string[] }>): string {
  const was = daysOf(seen);
  const lost = (d: number) => !dayOf(now, d) && cleared.some((c) => daysOf(c.week).has(d) && !c.since.some((w) => daysOf(w).get(d) === was.get(d)));
  return DAYS.flatMap((d) => (was.get(d) && !lost(d) ? [`${d}:${was.get(d)}`] : [])).join(',');
}
