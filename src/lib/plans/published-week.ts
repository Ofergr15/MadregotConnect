import type { SupabaseClient } from '@supabase/supabase-js';
import { COACH_ID } from '@/lib/constants';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { givenPlans, plansForRunner, type RunnerPlanRow } from './given-plan';
import { PLAN_STATUSES } from './plan-status';
import { sentWeekDays } from './sent-version';

/** One `weekly_plans` row of the club, as its readers select it. */
export interface ClubWeekRow {
  id: string;
  week_start_date: string;
  athlete_id?: string | null;
  status?: string | null;
  parsed_workouts: unknown;
}

/** `firstPackOnly`: the sent copy holds only pack 1's paces; packs 2 and 3 are empty lists in `parsed`, never pack 1's. */
export interface PublishedWeek { parsed: unknown; firstPackOnly?: true }

const isLive = (r: { status?: string | null }) => (PLAN_STATUSES as readonly string[]).includes(r.status ?? '');

/**
 * The PUBLISHED plan among one club week's rows (newest first), or null when the week was never published or was taken
 * back. A draft over a published week: the copy that was sent. A week sent before copies were kept: its row. A failed
 * read throws, it is not "no week". The usual week costs no read.
 */
export async function publishedOf(db: SupabaseClient, week: string, rows: ClubWeekRow[]): Promise<PublishedWeek | null> {
  const live = rows.find(isLive);
  if (live) return { parsed: live.parsed_workouts };
  if (!rows.length) return null;
  const sent = await sentWeekDays(db, week);
  if (sent?.group2) return { parsed: sent };
  if (sent) return { parsed: { ...sent, group2: { workouts: [] }, group3: { workouts: [] } }, firstPackOnly: true };
  const given = (await givenPlans(db as never, rows))[0];
  return given ? { parsed: given.parsed_workouts } : null;
}

/** The same, with its read. */
export async function publishedClubWeek(db: SupabaseClient, week: string): Promise<PublishedWeek | null> {
  const { data, error } = await db
    .from('weekly_plans')
    .select('id, week_start_date, athlete_id, status, parsed_workouts')
    .eq('coach_id', COACH_ID)
    .eq('week_start_date', week)
    .is('athlete_id', null)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return publishedOf(db, week, (data || []) as ClubWeekRow[]);
}

/** Many club weeks (rows newest first): each week's published plan. A week that could not be read is left out, and logged. */
export async function publishedByWeek(db: SupabaseClient, rows: ClubWeekRow[], where: string): Promise<Map<string, { parsed_workouts: unknown; firstPackOnly?: true }>> {
  const weeks = new Map<string, ClubWeekRow[]>();
  for (const r of rows) weeks.set(r.week_start_date, [...(weeks.get(r.week_start_date) ?? []), r]);
  const out = new Map<string, { parsed_workouts: unknown; firstPackOnly?: true }>();
  await Promise.all([...weeks].map(async ([week, of]) => {
    try {
      const plan = await publishedOf(db, week, of);
      if (plan) out.set(week, { parsed_workouts: plan.parsed, firstPackOnly: plan.firstPackOnly });
    } catch (err) { noteSwallowed(where, err); }
  }));
  return out;
}

/**
 * One runner's rows of one week, own and the club's (any order), as they were given to them: their own week when it was
 * (plansForRunner), else the club's published one. Throws when that could not be read.
 */
export async function publishedForRunner<T extends RunnerPlanRow & ClubWeekRow & { created_at?: string | null }>(db: SupabaseClient, rows: T[], athleteId: string | null | undefined): Promise<T[]> {
  const given = await plansForRunner(db as never, rows, athleteId);
  const own = given.filter((r) => !!r.athlete_id && r.athlete_id === athleteId);
  const club = given.filter((r) => !r.athlete_id);
  if (own.length || !club.length) return own;
  const live = club.filter(isLive);
  if (live.length) return live;
  const newest = [...club].sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
  const plan = await publishedOf(db, newest[0].week_start_date, newest);
  return plan ? [{ ...newest[0], parsed_workouts: plan.parsed }] : [];
}
