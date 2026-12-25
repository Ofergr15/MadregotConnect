import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';

/**
 * Do the runners have the club's workouts for that week, or is it timed to reach them by itself? A week built in the app has
 * no PDF. A draft nobody timed does not count, and a trainee's own week is not the club's. Throws when it was not read.
 */
export async function clubWeekReady(db: ReturnType<typeof createServerClient>, weekStart: string): Promise<boolean> {
  const { data: sent, error } = await db.from('weekly_plans').select('id').eq('coach_id', COACH_ID)
    .eq('week_start_date', weekStart).is('athlete_id', null).in('status', [...PLAN_STATUSES]).limit(1);
  if (error) throw error;
  if (sent?.length) return true;
  // `published` too: a timed week is marked so while it is still going out.
  const { data: timed, error: timedError } = await db.from('weekly_plan_versions').select('id')
    .eq('week_start', weekStart).is('athlete_id', null).in('state', ['scheduled', 'published']).limit(1);
  if (timedError) throw timedError;
  return !!timed?.length;
}
