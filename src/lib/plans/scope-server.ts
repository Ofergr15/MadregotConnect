import { createServerClient } from '@/lib/supabase/server';
import { isAcademyOnly } from '@/lib/plans/scope';
import { youthAthleteIds } from '@/lib/youth/world';

/**
 * Is this reader a youth (`athletes.is_youth`, migration 414)? A youth's week is only the
 * week written for them (their own `weekly_plans` rows) — never the adult club week or its
 * one-day sessions (Y2, youth spec: "a youth sees only the U21 world … their own plan").
 * A failed youth read keeps today's behaviour (false): the club week is not youth data, and
 * hiding a real member's plan is the worse failure. Reads the 60 s youth list (lib/youth/world.ts).
 */
export async function youthPlanReader(athleteId: string | null | undefined): Promise<boolean> {
  if (!athleteId) return false;
  try {
    const youth = await youthAthleteIds(createServerClient());
    return !youth.failed && youth.ids.has(athleteId);
  } catch {
    return false;
  }
}

/** The same for many runners at once: who of them is a youth. Unreadable = nobody, as above. */
export async function youthReaders(): Promise<ReadonlySet<string>> {
  try {
    const youth = await youthAthleteIds(createServerClient());
    return youth.failed ? new Set() : youth.ids;
  } catch {
    return new Set();
  }
}

/**
 * Does this reader's OWN plan row still count? Only while they are in the academy
 * (launch report N13): a removed trainee's future personal weeks stayed preferred over
 * the club's (lib/plans/scope.ts ranks "own" first whatever `is_academy` says), so the
 * club home kept showing the academy plan of someone who had left it.
 *
 * Fails OPEN — an error or a missing row keeps today's behaviour (own rows count),
 * because hiding a real trainee's plan is the worse failure. Uncached on purpose: the
 * plan reads beside it are cached for 300 s, and a removal must take effect now. Run it
 * beside the plan query, not before it.
 */
export async function ownPlanRowsCount(athleteId: string | null | undefined): Promise<boolean> {
  if (!athleteId) return false;
  // A youth's own rows always count, academy or not (Y2): they are the youth's only week.
  const youth = youthPlanReader(athleteId);
  try {
    const [{ data, error }, isYouth] = await Promise.all([
      createServerClient().from('athletes').select('is_academy').eq('id', athleteId).maybeSingle(),
      youth,
    ]);
    if (isYouth) return true;
    if (error || !data) return true;
    return (data as { is_academy?: boolean | null }).is_academy !== false;
  } catch {
    return true;
  }
}

/**
 * A personal week written by hand for one athlete (`add_personal_workout`, migration 176):
 * the club's week with that athlete's own day(s) swapped in, flagged `manual: true` on the
 * blob. It is theirs whether or not they are in the academy (2026-11-01).
 */
export function isManualPlan(row: { parsed_workouts?: unknown } | null | undefined): boolean {
  const blob = row?.parsed_workouts as { manual?: unknown } | null | undefined;
  return !!blob && typeof blob === 'object' && blob.manual === true;
}

/** One reader's own rows with the weeks a coach planned first, then those written by hand; each part keeps its order. */
export function coachWeeksFirst<T extends { parsed_workouts?: unknown }>(rows: T[]): T[] {
  return [...rows.filter((r) => !isManualPlan(r)), ...rows.filter(isManualPlan)];
}

/** Drop the reader's own rows when they no longer count. A manual week always counts. */
export function withoutOwnRows<T extends { athlete_id?: string | null; parsed_workouts?: unknown }>(rows: T[] | null | undefined, ownCount: boolean): T[] {
  const list = rows || [];
  return ownCount ? list : list.filter((r) => !r.athlete_id || isManualPlan(r));
}

/**
 * Is this reader academy-only (in the academy, no club group — lib/plans/scope.ts isAcademyOnly)?
 * Such a reader has no club week: the club's rows and one-day sessions are not served to them
 * (QA 11-18: the feed showed an academy-only trainee with no plan the CLUB week and a
 * "not on the watch" warning for it). Fails CLOSED to "club member" (false): an error keeps
 * today's behaviour. Uncached for the same reason as ownPlanRowsCount.
 * A youth reads like an academy-only trainee: their own week or nothing (youthPlanReader).
 */
export async function academyOnlyReader(athleteId: string | null | undefined): Promise<boolean> {
  if (!athleteId) return false;
  const youth = youthPlanReader(athleteId);
  try {
    const [{ data, error }, isYouth] = await Promise.all([
      createServerClient().from('athletes').select('is_academy, group_id').eq('id', athleteId).maybeSingle(),
      youth,
    ]);
    if (isYouth) return true;
    if (error || !data) return false;
    return isAcademyOnly(data as { is_academy?: boolean | null; group_id?: string | null });
  } catch {
    return false;
  }
}
