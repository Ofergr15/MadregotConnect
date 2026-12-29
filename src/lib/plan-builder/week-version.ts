import type { ParsedWorkout } from '@/lib/ai/types';
import { markChosen } from '@/lib/plans/marked-workout';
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
 * with the other days of the week. The coach's mark ("important") is one character more at the end, and none where nobody
 * chose: a week without marks keeps the version it always had, and whoever asks about the workouts alone can leave it out.
 */
export const workoutVersion = (w: ParsedWorkout): string => contentVersion(w) + (markChosen(w) ? Number(w.important) : '');
/** The same without the mark. */
export const contentVersion = (w: ParsedWorkout): string => bodyRev({
  name: (w.name ?? '').trim(),
  title: w.workoutName ?? null,
  note: w.description || null,
  steps: w.steps ?? [],
  km: [w.distanceMinKm ?? null, w.distanceMaxKm ?? null],
  optional: w.optional === true,
}).slice(0, LONG);
const LONG = 12;
/** A version of a day, a week or the club's week, without the marks in it. */
export const withoutMarks = (version: string): string => version.replace(/([0-9a-f]{12})[01](?![0-9a-f])/g, '$1');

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
 * Is every mark of the day `from` in the day `into` as well? Of the same workout, or of one that was edited: one that `from`
 * does not have. Which of several it was edited to can't be told, so then all of them must have the mark. Not asked about: a
 * mark that was there before (`was`).
 */
function marksIn(from: string, into: string, was: string): boolean {
  const split = (day: string) => day.split('+').filter(Boolean);
  const old = split(was), there = split(into);
  const rest = split(from).filter((v) => {
    const at = there.indexOf(v);
    if (at >= 0) there.splice(at, 1);
    return at < 0 && v.length > LONG && !old.includes(v);
  });
  const known = new Set(split(withoutMarks(from)));
  const edited = there.filter((t) => !known.has(withoutMarks(t)));
  return rest.every((v) =>
    // The same workout with another mark, or none, is not an edited one.
    !there.some((t) => withoutMarks(t) === withoutMarks(v))
    && edited.length > 0 && edited.every((t) => t.length > LONG && t.at(-1) === v.at(-1)));
}
/**
 * Does writing `mine` over the day `now` lose what somebody did since it was `was`? Not when they only marked a workout
 * and the write has that mark: a page that doesn't know the mark gets it from the stored week (lib/plans/carry-mark.ts).
 */
const loses = (was: string, now: string, mine: string): boolean =>
  now !== was && now !== mine && !(withoutMarks(now) === withoutMarks(was) && marksIn(now, mine, was));

/**
 * The days a save would write over that are not what its screen saw (`seen`, a `weekVersionOf`), of the days in `open`.
 * A day that already holds what the save writes is not one of them: that is the same save, sent again.
 */
export function changedDays(seen: string, now: ParsedWorkout[], writing: ParsedWorkout[], open: ReadonlySet<number>): number[] {
  const was = daysOf(seen);
  return DAYS.filter((d) => open.has(d) && loses(was.get(d) ?? '', dayOf(now, d), dayOf(writing, d)));
}

/**
 * A draft that was begun on the week `seen` and goes out on the week as it is `now`. A day the draft did not touch
 * (`kept`) is taken as it is now; a day it did touch and somebody else changed too is `changed`, and is for a person to decide.
 */
export function joinDraft(seen: string, now: ParsedWorkout[], draft: ParsedWorkout[]): { kept: number[]; changed: number[] } {
  const was = daysOf(seen);
  const moved = changedDays(seen, now, draft, new Set(DAYS));
  // A mark the draft got from the week as it is now is not its coach's.
  const untouched = (d: number) => {
    const mine = dayOf(draft, d), old = was.get(d) ?? '';
    return mine === old || (withoutMarks(mine) === withoutMarks(old) && marksIn(mine, dayOf(now, d), old));
  };
  return { kept: moved.filter(untouched), changed: moved.filter((d) => !untouched(d)) };
}

/** The days whose workouts are the same in both, an empty day too. A mark is no difference: it is not on a watch. */
export const daysAlike = (a: ParsedWorkout[], b: ParsedWorkout[]): number[] => DAYS.filter((d) => withoutMarks(dayOf(a, d)) === withoutMarks(dayOf(b, d)));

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
    return loses(old, now, mine) && !(told.includes(d) && mine !== old);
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
  const was = daysOf(seen), bare = daysOf(withoutMarks(seen));
  const lost = (d: number) => !dayOf(now, d) && cleared.some((c) => daysOf(c.week).has(d) && !c.since.some((w) => daysOf(withoutMarks(w)).get(d) === bare.get(d)));
  return DAYS.flatMap((d) => (was.get(d) && !lost(d) ? [`${d}:${was.get(d)}`] : [])).join(',');
}

/** `source.kind` of a draft that was written over (by the clock, by a publish, or by a save that named no version), kept to be found again (./timed-beside). It was never anybody's week: no reader of the versions counts it. */
export const REPLACED_UNSENT = 'replaced_unsent';
export const isKept = (v: { source?: unknown }): boolean => (v.source as { kind?: unknown } | null | undefined)?.kind === REPLACED_UNSENT;
