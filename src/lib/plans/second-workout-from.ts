/**
 * Two workouts on one day and only the second was run: today the first one's row takes that run and reads as done.
 * From this day on (YYYY-MM-DD) the first is missed and the second done, and every day with two workouts has both
 * listed and counted.
 *
 * null = off, everything as it always was. Turning it on is the owner's decision.
 *
 * NEVER A DATE IN THE PAST. Nothing is stored: the weeks are graded when they are read, so a past date would grade past
 * days again and change counts and scores people have already seen. Set it to a day after the one it goes live, and
 * write the day you set it in SECOND_WORKOUT_SET_ON; secondWorkoutFrom.test.ts refuses the rest.
 */
export const SECOND_WORKOUT_FROM: string | null = null;
/** The day SECOND_WORKOUT_FROM was last changed (YYYY-MM-DD); null while it is null. */
export const SECOND_WORKOUT_SET_ON: string | null = null;

/**
 * From this day on the second workout is shown beside the first and counted nowhere: the day's own row, every count and
 * every grade stay as they are, and so do the reminders, the titles in the pack and in shares, and how a report is saved.
 * null = off. The same rule: never a date in the past. A day counted by
 * SECOND_WORKOUT_FROM is shown in any case.
 */
export const SECOND_WORKOUT_SHOWN_FROM: string | null = null;
/** The day SECOND_WORKOUT_SHOWN_FROM was last changed; null while it is null. */
export const SECOND_WORKOUT_SHOWN_SET_ON: string | null = null;

/** The day this rule was written: no start day is earlier. */
const WRITTEN_ON = '2026-12-25';
const isDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d);

/** Why this start day must not ship, or null when it may. `today`: a set day cannot be later than the day of the check. */
export function startDayProblem(from: string | null, setOn: string | null, today: string): string | null {
  if (from === null) return setOn === null ? null : 'a set day without a start day';
  if (setOn === null) return 'write the day it was set';
  if (!isDay(from) || !isDay(setOn)) return 'not a date';
  if (setOn < WRITTEN_ON || setOn > today) return 'not the day it was set';
  return from > setOn ? null : 'the start day has already begun: past days would be graded again';
}
