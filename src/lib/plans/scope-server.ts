import { createServerClient } from '@/lib/supabase/server';
import { isAcademyOnly } from '@/lib/plans/scope';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { youthAthleteIds } from '@/lib/youth/world';

/**
 * Is this reader a youth (`athletes.is_youth`, migration 414)? A youth's week is only the
 * week written for them (their own `weekly_plans` rows) — never the adult club week or its
 * one-day sessions (Y2, youth spec: "a youth sees only the U21 world … their own plan").
 * Null = the youth list could not be read: never "an adult", so nobody gets the club's week on it.
 * Reads the 60 s youth list (lib/youth/world.ts), which keeps the last good one when a read fails.
 */
export async function youthPlanReader(athleteId: string | null | undefined): Promise<boolean | null> {
  if (!athleteId) return false;
  try {
    const youth = await youthAthleteIds(createServerClient());
    return youth.failed ? null : youth.ids.has(athleteId);
  } catch {
    return null;
  }
}

/** Whether this reader is a youth could not be read, so whose week they read is not known. */
export class YouthNotRead extends Error {
  constructor() {
    super('youth-not-read');
    this.name = 'YouthNotRead';
  }
}

/** The same for many runners at once: who of them is a youth. Null = could not be read, as above. */
export async function youthReaders(): Promise<ReadonlySet<string> | null> {
  try {
    const youth = await youthAthleteIds(createServerClient());
    return youth.failed ? null : youth.ids;
  } catch {
    return null;
  }
}

/**
 * Does this reader's OWN plan row still count? Only while they are in the academy
 * (launch report N13): a removed trainee's future personal weeks stayed preferred over
 * the club's (lib/plans/scope.ts ranks "own" first whatever `is_academy` says), so the
 * club home kept showing the academy plan of someone who had left it.
 *
 * Fails OPEN — an error or a missing row keeps today's behaviour (own rows count),
 * because hiding a real trainee's plan is the worse failure; the same when it is not known
 * whether they are a youth. Uncached on purpose: the
 * plan reads beside it are cached for 300 s, and a removal must take effect now. Run it
 * beside the plan query, not before it. `onUnread` is told when the "true" is only that fallback.
 */
export async function ownPlanRowsCount(athleteId: string | null | undefined, onUnread?: () => void): Promise<boolean> {
  if (!athleteId) return false;
  // A youth's own rows always count, academy or not (Y2): they are the youth's only week.
  const youth = youthPlanReader(athleteId);
  try {
    const [{ data, error }, isYouth] = await Promise.all([
      createServerClient().from('athletes').select('is_academy').eq('id', athleteId).maybeSingle(),
      youth,
    ]);
    if (isYouth === null) onUnread?.();
    if (isYouth !== false) return true;
    if (error || !data) { onUnread?.(); return true; }
    return (data as { is_academy?: boolean | null }).is_academy !== false;
  } catch {
    onUnread?.();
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
 * Not known whether they are a youth: it THROWS YouthNotRead, unless they are academy-only anyway. The
 * route then answers an error and the phone keeps its saved week; "no plan" would replace it.
 * `onUnread` is told when a "club member" is only the fallback of a failed read.
 */
export async function academyOnlyReader(athleteId: string | null | undefined, onUnread?: () => void): Promise<boolean> {
  if (!athleteId) return false;
  const youth = youthPlanReader(athleteId);
  try {
    const [{ data, error }, isYouth] = await Promise.all([
      createServerClient().from('athletes').select('is_academy, group_id').eq('id', athleteId).maybeSingle(),
      youth,
    ]);
    if (isYouth) return true;
    if (!error && isAcademyOnly(data as { is_academy?: boolean | null; group_id?: string | null } | null)) return true;
    if (isYouth === null) throw new YouthNotRead();
    if (error) onUnread?.();
    return false;
  } catch (err) {
    if (err instanceof YouthNotRead) throw err;
    const isYouth = await youth;
    if (isYouth === null) throw new YouthNotRead();
    if (!isYouth) onUnread?.();
    return isYouth;
  }
}

/**
 * Who of these has no club week, by the same rule as `academyOnlyReader`, for a caller that is about to
 * WRITE somebody's week (R2-06). That one answers "club member" when a read fails, which is right for a
 * screen; here it would save the club's whole week as theirs. So this one THROWS when a read fails or a
 * runner is not found, and does not use the kept youth list, which can be an old one while reads fail.
 */
export async function noClubWeekIds(db: ReturnType<typeof createServerClient>, athleteIds: string[]): Promise<ReadonlySet<string>> {
  const ids = [...new Set(athleteIds)];
  if (!ids.length) return new Set();
  const [who, youth] = await Promise.all([
    db.from('athletes').select('id, is_academy, group_id').in('id', ids),
    db.from('athletes').select('id, is_youth').in('id', ids),
  ]);
  if (who.error) throw who.error;
  // Before migration 414 there are no youth.
  if (youth.error && !isMissingColumn(youth.error, 'is_youth')) throw youth.error;
  const rows = new Map(((who.data || []) as Array<{ id: string; is_academy: boolean | null; group_id: string | null }>).map((a) => [a.id, a]));
  const young = new Set(((youth.data || []) as Array<{ id: string; is_youth: boolean | null }>).filter((a) => a.is_youth === true).map((a) => a.id));
  for (const id of ids) if (!rows.has(id)) throw new Error(`noClubWeekIds: no athlete row for ${id}`);
  return new Set(ids.filter((id) => young.has(id) || isAcademyOnly(rows.get(id))));
}
