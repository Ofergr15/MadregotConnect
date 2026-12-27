import { isManualPlan } from '@/lib/plans/scope-server';
import { isAcademyOnly } from '@/lib/plans/scope';
import { extractWorkouts } from '@/lib/plans/workout-parsing';

/**
 * WHOSE WEEK GOES TO THIS RUNNER'S WATCH, in one place for every door that decides it by itself:
 * the runner's own send and a reconnect (own-week.ts), "send again" on one day (resend-day.ts),
 * and what counts as missing from the watch (missing.ts).
 *
 *   the trainee's academy week > a week written by hand for them > the club's.
 *
 * An academy week counts only while they are in the academy; a youth's own week always does. An
 * academy-only trainee and a youth have no club week. Rows come already split by whether they were
 * given (lib/plans/given-plan.ts): a draft is not a plan, and one that could not be read is not
 * "no plan", so nothing else goes in its place.
 *
 * A week by hand whose club's week was not read is in `unread` with the runner's own days alone: all of it for someone
 * with no club week, "not read" for anyone else.
 *
 * `youth` null = could not be read. Only an academy trainee's own week is sure then; anything else is
 * "not read". `ownOnly` is true, so no day of the club's goes with a workout written for them.
 */
export interface OwnPlanRow { id: string; parsed_workouts?: unknown; athlete_id?: string | null }
export interface OwnPlanRunner { id: string; is_academy?: boolean | null; group_id?: string | null }

export interface OwnPlan<T> {
  plan: T | null;
  kind: 'academy' | 'manual' | 'club' | null;
  /** The runner has no club week at all. */
  ownOnly: boolean;
  /** The plan that would be theirs could not be read. `plan` is null then. */
  notRead: boolean;
}

/** The reads of the weeks themselves that failed: the runner's own rows, the club's row. */
export interface FailedReads { own?: boolean; club?: boolean }

/** This runner's weeks by hand, also when the club's week was not read: their own days in it are sure. Not one with no such day: that is not known. */
export const weeksByHandOf = <T extends OwnPlanRow>(split: { given: T[]; unread: T[] }, athleteId: string): T[] =>
  [...split.given, ...split.unread.filter((p) => extractWorkouts(p.parsed_workouts as never).length)].filter((p) => p.athlete_id === athleteId && isManualPlan(p));

/** Pure. Within a kind the first row wins: pass them newest first. */
export function chooseOwnPlan<T extends OwnPlanRow>(runner: OwnPlanRunner, youth: boolean | null, split: { given: T[]; unread: T[] }, failed: FailedReads = {}): OwnPlan<T> {
  const ownOnly = youth !== false || isAcademyOnly(runner);
  const ownFirst = !!runner.is_academy || youth === true;
  const mine = split.given.filter((p) => p.athlete_id === runner.id);
  const academy = ownFirst ? mine.find((p) => !isManualPlan(p)) ?? null : null;
  const none = (notRead: boolean): OwnPlan<T> => ({ plan: null, kind: null, ownOnly, notRead });
  // No rows because the read failed is not "no week of their own".
  if (failed.own) return none(true);
  if (academy) return { plan: academy, kind: 'academy', ownOnly, notRead: false };
  if (ownFirst && split.unread.some((p) => p.athlete_id === runner.id && !isManualPlan(p))) return none(true);
  if (youth === null && !isAcademyOnly(runner)) return none(true);
  const manual = mine.find(isManualPlan);
  if (manual) return { plan: manual, kind: 'manual', ownOnly, notRead: false };
  const alone = split.unread.find((p) => p.athlete_id === runner.id && isManualPlan(p));
  if (alone) return ownOnly && extractWorkouts(alone.parsed_workouts as never).length ? { plan: alone, kind: 'manual', ownOnly, notRead: false } : none(true);
  if (ownOnly) return none(false);
  const club = split.given.find((p) => !p.athlete_id);
  if (club) return { plan: club, kind: 'club', ownOnly, notRead: false };
  return none(!!failed.club || split.unread.some((p) => !p.athlete_id));
}
