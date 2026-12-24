import type { createServerClient } from '@/lib/supabase/server';
import { isManualPlan, ownPlanRowsCount } from '@/lib/plans/scope-server';
import { extractWorkouts, hasSteps, planDayKey } from '@/lib/plans/workout-parsing';

type Db = ReturnType<typeof createServerClient>;
interface OwnWeek { athlete_id: string | null; status?: string | null; parsed_workouts?: unknown }

/**
 * The dates each runner's OWN published week makes a rest day (a row with no steps, and no workout
 * beside it). A rest day leaves no delivery to say the day is theirs, so the sender reads it here to
 * keep the club's workout off it (lib/garmin/push-week.ts), and lib/watch/missing.ts to not call that
 * workout missing. Best effort: unread = no rest days.
 */
export async function ownRestDays(db: Db, athleteIds: string[], weekStart: string, opts: { orThrow?: boolean } = {}): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  if (!athleteIds.length) return out;
  try {
    const { data, error } = await db.from('weekly_plans').select('id, athlete_id, week_start_date, status, parsed_workouts')
      .in('athlete_id', athleteIds).eq('week_start_date', weekStart).in('status', ['pushed', 'partial']);
    if (opts.orThrow && error) throw error;
    const left = new Map<string, boolean>();
    for (const plan of (data || []) as OwnWeek[]) {
      const id = plan.athlete_id;
      if (!id || !athleteIds.includes(id)) continue;
      const week = extractWorkouts(plan.parsed_workouts as never);
      const rest = week.filter((w) => !hasSteps(w) && !week.some((o) => o.dayOfWeek === w.dayOfWeek && hasSteps(o)));
      if (!rest.length) continue;
      // Someone who left the academy is back on the club's week (push-week.ts personalDeliveryDays).
      if (!isManualPlan(plan)) {
        if (!left.has(id)) left.set(id, !(await ownPlanRowsCount(id)));
        if (left.get(id)) continue;
      }
      const days = out.get(id) ?? new Set<string>();
      for (const w of rest) days.add(planDayKey(weekStart, w.dayOfWeek));
      out.set(id, days);
    }
  } catch (err) {
    if (opts.orThrow) throw err;
    // best-effort, as above
  }
  return out;
}
