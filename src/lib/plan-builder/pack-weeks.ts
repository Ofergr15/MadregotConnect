import { splitIntoGroups } from '@/lib/ai/splitGroups';
import type { GroupedWeeklyPlans, PackWeeks, ParsedWeeklyPlan, ParsedWorkout } from '@/lib/ai/types';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import type { GroupNo } from './diff';

/**
 * A PACK WITH A WEEK OF ITS OWN, beside the club's (switch `group_weeks`).
 *
 * It is a layer of the club's version: `body.workouts` stays the club's week, which the builder edits, and `body.packWeeks[n]` is what
 * pack n gets instead of it. A body that has no `packWeeks` says nothing about them (every page saves only `workouts`), so a publish
 * of the club's week leaves the packs' own as they are; `{}` says that none is left.
 *
 * The plan row (`weekly_plans`) holds what each pack gets, as three lists: every reader of a week knows that shape since the web
 * planner. `builder` beside them is the week as the builder has it, so that nothing of it is guessed back from the lists.
 */

const PACKS: GroupNo[] = [1, 2, 3];
export interface PackRow extends GroupedWeeklyPlans { builder: { list: ParsedWorkout[]; packWeeks: PackWeeks } }

/** The packs with a week of their own. */
export const ownPacks = (body: { packWeeks?: PackWeeks } | null | undefined): GroupNo[] => PACKS.filter((n) => !!body?.packWeeks?.[n]);

/** The week as its row holds it. No pack with its own = the one list, exactly as always. */
export function rowOf(body: ParsedWeeklyPlan): ParsedWeeklyPlan | PackRow {
  const { packWeeks, ...club } = normalizeParsedWorkouts(body);
  if (!packWeeks || !ownPacks(body).length) return club;
  return { ...splitIntoGroups({ ...club, packWeeks }), builder: { list: club.workouts, packWeeks } };
}

/** The builder's week off a row that `rowOf` made. Null = it is not one, or its lists were changed since by another door. */
export function bodyOfRow(stored: unknown, same: (a: ParsedWorkout[], b: ParsedWorkout[]) => boolean): ParsedWeeklyPlan | null {
  const row = stored as Partial<PackRow> | null;
  if (!row || !Array.isArray(row.builder?.list) || !ownPacks(row.builder).length) return null;
  const body: ParsedWeeklyPlan = { workouts: row.builder.list, packWeeks: row.builder.packWeeks };
  const lists = splitIntoGroups(body);
  return PACKS.every((n) => same(lists[`group${n}`].workouts, row[`group${n}`]?.workouts ?? [])) ? body : null;
}

/** `next` with the packs' own weeks of the week that is out, when it says nothing about them. */
export const withOwnPacks = (next: ParsedWeeklyPlan, out: ParsedWeeklyPlan | null | undefined): ParsedWeeklyPlan =>
  (next.packWeeks || !ownPacks(out).length ? next : { ...next, packWeeks: out!.packWeeks });

/** What pack n gets of a week. */
export const weekOfPack = (body: ParsedWeeklyPlan, n: GroupNo): ParsedWorkout[] => splitIntoGroups(normalizeParsedWorkouts(body))[`group${n}`].workouts;
