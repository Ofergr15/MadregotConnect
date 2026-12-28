import type { createServerClient } from '@/lib/supabase/server';

type Db = ReturnType<typeof createServerClient>;

/**
 * Of these weeks, the ones that are nobody's plan for this trainee: no club group today, and no week their coach wrote (a race
 * that staff wrote is not such a week). The week board draws the club's workouts in none of them, by this same condition
 * (api/academy/week-board, `ownWeek`). `athlete`: the row as it was read. With no `group_id` in it the group is not known, and
 * nothing is taken away. Throws when the weeks could not be read.
 */
export async function weeksWithNoPlan(db: Db, athleteId: string, athlete: object | null | undefined, weeks: string[]): Promise<Set<string>> {
  if (!athlete || (athlete as { group_id?: string | null }).group_id !== null || !weeks.length) return new Set();
  const { data, error } = await db.from('weekly_plans').select('week_start_date, manual:parsed_workouts->manual').eq('athlete_id', athleteId).in('week_start_date', weeks);
  if (error) throw error;
  const own = new Set(((data || []) as Array<{ week_start_date: string; manual?: unknown }>).filter((r) => r.manual !== true).map((r) => String(r.week_start_date).slice(0, 10)));
  return new Set(weeks.filter((w) => !own.has(w)));
}
