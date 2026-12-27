/**
 * The first week that follows S37 (club-week.ts): from the week that begins on this day (YYYY-MM-DD, a Sunday), a run of an
 * academy trainee with no pack, or of a youth, is not scored against the club's week. A week that began before it keeps
 * what it has today: its scores, its planned numbers, and its rows in `activity_plan_matches`.
 *
 * null = S37 IS OFF FOR SCORES: old weeks keep everything, and new runs of these people are still scored against the
 * club's week, as before S37. "Nothing old changes and nothing new is scored wrongly" needs a day: with none, no week can
 * be told to be old, and a week taken as new while it runs would get its club scores back once it is over.
 *
 * RELEASE: deploy with it unset, and set it in a small second deploy early in a week, to the next Sunday; write the day it
 * was set in CLUB_WEEK_RULE_SET_ON. Weeks are graded when they are read, so in a week that has begun scores would go that
 * its runner has already seen: clubWeekFrom.test.ts refuses such a date, and cannot see a late deploy. Not live before that
 * Sunday 00:00 Israel time: move both dates. Once that Sunday has passed it is never moved.
 *
 * GOING BACK: to a version with the same dates, or to one that has this file with the date unset (old weeks are safe there,
 * new ones are scored against the club's week again). Never to one with S37 and without this file (packages 8, 9 and 10 as
 * first built): a sync there deletes old matches for good. Nor to package 7 or older once package 9 has been live: its
 * matcher does not know that a run can be tied to another plan of its week, so in a week with both it deletes the matches
 * to the runner's own week and then fails to save them.
 */
export const CLUB_WEEK_RULE_FROM: string | null = null;
/** The day CLUB_WEEK_RULE_FROM was set (YYYY-MM-DD); null while it is null. */
export const CLUB_WEEK_RULE_SET_ON: string | null = null;

/** The day this rule was written: it is not set earlier. */
const WRITTEN_ON = '2026-12-25';
const isDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d);

/** Why this start must not ship, or null when it may. `today`: a set day cannot be later than the day of the check. */
export function startWeekProblem(from: string | null, setOn: string | null, today: string): string | null {
  if (from === null) return setOn === null ? null : 'a set day without a start';
  if (setOn === null) return 'write the day it was set';
  if (!isDay(from) || !isDay(setOn)) return 'not a date';
  if (new Date(from).getUTCDay() !== 0) return 'not the start of a week (a Sunday)';
  if (setOn < WRITTEN_ON || setOn > today) return 'not the day it was set';
  return from > setOn ? null : 'the week has already begun: scores people have seen would go';
}
