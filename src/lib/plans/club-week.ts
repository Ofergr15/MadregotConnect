import type { createServerClient } from '@/lib/supabase/server';
import { noClubWeek, readPackHistory, type PackHistoryRow } from '@/lib/groups/pack-history';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { youthAthleteIds, type YouthRead } from '@/lib/youth/world';
import { CLUB_WEEK_RULE_FROM } from './club-week-from';
import { givenByRow } from './given-plan';

type Db = ReturnType<typeof createServerClient>;
type Who = { id: string; is_academy?: boolean | null; group_id?: string | null };

/** True when the club's week is not this runner's that week: with no week of their own, they have no plan. */
export type NoClubWeek = (athleteId: string, weekStart: string) => boolean;

/** Does this week follow S37? One that began before the rule's first week keeps the scores and matches it has (club-week-from.ts). */
export const clubWeekRuleOn = (weekStart: string): boolean => !!CLUB_WEEK_RULE_FROM && weekStart.slice(0, 10) >= CLUB_WEEK_RULE_FROM;

/**
 * Whose week the club's is not (S37): an academy trainee with no club group when the week started
 * (`noClubWeek`, S32's rule), and a youth. Throws when the youth list could not be read: a youth in a pack
 * would pass for a club runner; with `whenAsked` only the answer that hangs on it throws (no pack that week is no club
 * week, youth or not). For readers of many runners at once, who hold the rows already.
 *
 * Only from the rule's first week on. `everyWeek`: for a reader that says what is planned and scores nothing (the
 * trainee's home, the reminder), which never gave somebody with no pack the club's week, or tells of a day to come.
 */
export function noClubWeekFor(athletes: Who[], history: PackHistoryRow[], youth: YouthRead, opts: { whenAsked?: boolean; everyWeek?: boolean } = {}): NoClubWeek {
  if (!opts.everyWeek && !CLUB_WEEK_RULE_FROM) return () => false;
  const unread = () => new Error('The youth list could not be read');
  if (youth.failed && !opts.whenAsked) throw unread();
  const byId = new Map(athletes.map((a) => [a.id, a]));
  const historyOf = new Map<string, PackHistoryRow[]>();
  for (const r of history) historyOf.set(r.athlete_id, [...(historyOf.get(r.athlete_id) ?? []), r]);
  return (athleteId, weekStart) => {
    if (!opts.everyWeek && !clubWeekRuleOn(weekStart)) return false;
    if (youth.ids.has(athleteId) || noClubWeek(byId.get(athleteId), historyOf.get(athleteId) ?? [], weekStart)) return true;
    if (youth.failed) throw unread();
    return false;
  };
}

/**
 * The same, with its reads. Throws when the runners or their packs of that week could not be read: "is the club's week theirs"
 * is then unknown, and neither a grade against it nor "no plan" is an answer.
 */
export async function loadNoClubWeek(db: Db, athleteIds: string[], opts: { whenAsked?: boolean; everyWeek?: boolean } = {}): Promise<NoClubWeek> {
  const ids = [...new Set(athleteIds)];
  if (!ids.length || (!opts.everyWeek && !CLUB_WEEK_RULE_FROM)) return () => false;
  const [who, history, youth] = await Promise.all([
    db.from('athletes').select('id, is_academy, group_id').in('id', ids),
    readPackHistory(db, ids, { orThrow: true }),
    youthAthleteIds(db),
  ]);
  if (who.error && !isMissingColumn(who.error)) throw who.error;
  return noClubWeekFor((who.data || []) as Who[], history, youth, opts);
}

type PlanRow = { athlete_id?: string | null; week_start_date?: string | null; status?: string | null; parsed_workouts?: unknown };
const weekOf = (r: PlanRow) => String(r.week_start_date ?? '').slice(0, 10);

/**
 * Among one runner's rows, is there a club week that may be their plan? Not beside a week of their own that its row says
 * was given: that one wins, so whoever has it is not failed by a pack history or youth list that could not be read.
 * Nor in a week before the rule (`everyWeek`: as above).
 */
export function clubWeekMatters(athleteId: string, rows: PlanRow[], opts: { everyWeek?: boolean } = {}): boolean {
  const own = new Set(rows.filter((r) => r.athlete_id === athleteId && givenByRow(r)).map(weekOf));
  return rows.some((r) => !r.athlete_id && !own.has(weekOf(r)) && (opts.everyWeek || clubWeekRuleOn(weekOf(r))));
}

/** `rows` (own and club weeks of one runner) without the club weeks that are not theirs. No club week that matters: no read. */
export async function withoutClubWeeksNotTheirs<T extends PlanRow>(
  db: Db, athleteId: string | null | undefined, rows: T[],
): Promise<T[]> {
  if (!athleteId || !clubWeekMatters(athleteId, rows)) return rows;
  const noClub = await loadNoClubWeek(db, [athleteId]);
  return rows.filter((r) => r.athlete_id || !r.week_start_date || !noClub(athleteId, String(r.week_start_date).slice(0, 10)));
}

type MatchedPlan = { athlete_id?: string | null; week_start_date?: string | null };

/**
 * A stored match to the club's week that nobody made by hand, in a week that follows the rule: the only kind whose runner
 * has to be looked up. A watch's own match (`garmin_workout`, `apple_workout`) is one too: its row stays, and does not score.
 */
export const isClubMatch = (plan: MatchedPlan | null | undefined, method?: string | null): boolean =>
  method !== 'manual' && !!plan && !plan.athlete_id && !!plan.week_start_date && clubWeekRuleOn(String(plan.week_start_date));

/**
 * Does a stored match (`activity_plan_matches`) count for its runner? One to the club's week does not when
 * that week was never theirs (from the rule's first week on). One staff made by hand counts always.
 */
export async function matchIsTheirs(
  db: Db, athleteIds: string[],
): Promise<(athleteId: string, plan: MatchedPlan | null | undefined, method?: string | null) => boolean> {
  const noClub = await loadNoClubWeek(db, athleteIds);
  return (athleteId, plan, method) => !isClubMatch(plan, method) || !noClub(athleteId, String(plan!.week_start_date).slice(0, 10));
}

/** A `weekly_plans` read whose failure is only "the personal weeks are not there yet" (migration 019). Any other failure is not "no plan". */
export function planRowsOrThrow<T>(res: { data: T[] | null; error: unknown }): T[] {
  if (res.error && !isMissingColumn(res.error, 'athlete_id')) throw res.error;
  return res.error ? [] : res.data || [];
}
