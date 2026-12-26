/**
 * "Runners by age" as four groups with a count, behind `club_numbers_age_groups`. While it is on, the kept copy has, beside the
 * list of ages, how many people are in each group (`insights.ageCounts`, four numbers, no ages and no dates). They are for the
 * server only and are turned into the answer at the last step, when it leaves the server. Pure.
 *
 * A person is in the group of their age on 1 January of the current year: everyone moves on the same day, so two answers do not
 * show whose birthday was in between.
 *
 * When any group has fewer than `MIN_IN_GROUP` people none of the four is given: how many there are in all is in the same
 * answer, and one missing number would be the difference.
 */
export const MIN_IN_GROUP = 4;
export const AGE_GROUPS = ['under30', '30-34', '35-39', '40plus'] as const;
/** `count` null = not shown: a group, this one or another, is too small. Never "nobody". */
export interface AgeCount { group: (typeof AGE_GROUPS)[number]; count: number | null }

/** The edge of each group: for an app that counts a list of ages by itself. */
const EDGE = [29, 30, 35, 40];
const groupOf = (age: number) => (age < 30 ? 0 : age < 35 ? 1 : age < 40 ? 2 : 3);

/** How many people are in each group, by their age on 1 January of the year of `today` (an Israel date). */
export function ageCountsOf(birthDates: Array<string | null>, today: string): number[] {
  const year = Number(today.slice(0, 4)), counts = AGE_GROUPS.map(() => 0);
  for (const b of birthDates) {
    const age = b ? year - Number(b.slice(0, 4)) - (b.slice(5, 10) > '01-01' ? 1 : 0) : NaN;
    if (Number.isFinite(age)) counts[groupOf(age)]++;
  }
  return counts;
}

type Kept = { insights?: { ageCounts?: unknown } } | null;
const countsIn = (body: unknown): number[] | null => {
  const c = (body as Kept)?.insights?.ageCounts;
  return Array.isArray(c) && c.length === AGE_GROUPS.length ? c as number[] : null;
};
/** A copy kept before the switch went on has none: it is worked out again, not answered from. */
export const hasAgeCounts = (body: unknown): boolean => !!countsIn(body);

/** The answer with the switch off, from a copy kept while it was on: as before, without the counts. */
export function withoutAgeCounts<T>(body: T): T {
  if (!countsIn(body)) return body;
  const insights = { ...(body as { insights: { ageCounts?: unknown } }).insights };
  delete insights.ageCounts;
  return { ...body, insights };
}

/**
 * The answer with `insights.ageGroups`. `insights.ages` stays for an app from before the groups: the edge of the group for
 * each person, never their own age, and 0 and 99 at the two ends, which that app names. Empty when the groups are not shown,
 * as they are not when the kept copy has no counts. The kept copy itself is not changed.
 */
export function withAgeGroups<T>(body: T): T {
  if (!(body as Kept)?.insights) return body;
  const counts = countsIn(body) ?? AGE_GROUPS.map(() => 0);
  const shown = counts.every((n) => n >= MIN_IN_GROUP);
  const ages = shown ? counts.flatMap((n, i) => Array<number>(n).fill(EDGE[i])) : [];
  if (shown) { ages[0] = 0; ages[ages.length - 1] = 99; }
  const ageGroups: AgeCount[] = AGE_GROUPS.map((group, i) => ({ group, count: shown ? counts[i] : null }));
  const rest = withoutAgeCounts(body);
  return { ...rest, insights: { ...(rest as { insights: object }).insights, ages, ageGroups } };
}
