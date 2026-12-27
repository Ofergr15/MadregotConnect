import type { createServerClient } from '@/lib/supabase/server';
import { plansForRunner, type RunnerPlanRow } from '@/lib/plans/given-plan';
import { pickedByHand } from '@/lib/plans/by-hand';
import { withoutClubWeeksNotTheirs } from '@/lib/plans/club-week';
import { planRowsFilter, prefersPlan } from '@/lib/plans/scope';
import { isManualPlan, ownPlanRowsCount } from '@/lib/plans/scope-server';
import { planWeekStartOf } from '@/lib/utils';
import { buildWeekBreakdown } from '@/lib/plans/workout-parsing';
import { weekTargetRange, type WeekTarget } from '@/lib/plans/week-target';

/**
 * The target band for a LIST of past weeks, each computed from its own plan.
 *
 * The volume chart needed this because a single band drawn across twelve weeks
 * is a lie in a club whose plan changes every week: a 78 km week can sit under
 * the current 101–120 band and look like a miss when the plan that week asked
 * for 70–85 and the athlete was on it. Nothing extra had to be stored — every
 * week already keeps its own `weekly_plans` row with its own `parsed_workouts`,
 * so the band is recoverable per week from the plan the athlete actually had.
 *
 * Weeks with no plan row, or a row that was never parsed into structured
 * workouts, come back absent rather than borrowing a neighbour's band. The chart
 * then draws no zone over them, which is the truth: there is no target on record
 * for that week.
 */
export async function fetchWeekTargets(
  supabase: { from: (t: string) => any },
  coachId: string,
  weekStarts: string[],
  /** Whose chart it is: the club's weeks and their own, never another trainee's. */
  athleteId: string,
  /** The runner's own chart: a plan nobody was given is no target, and one that could not be read leaves its week without one. */
  opts: { forRunner?: boolean } = {},
): Promise<Map<string, WeekTarget>> {
  const out = new Map<string, WeekTarget>();
  if (weekStarts.length === 0) return out;

  const [{ data }, ownCount] = await Promise.all([
    supabase
      .from('weekly_plans')
      .select('id, athlete_id, week_start_date, parsed_workouts, status')
      .eq('coach_id', coachId)
      .or(planRowsFilter(athleteId))
      .in('week_start_date', weekStarts)
      .order('created_at', { ascending: true }),
    ownPlanRowsCount(athleteId),
  ]);
  const thisWeek = planWeekStartOf();
  // A trainee who left the academy ran the weeks behind them by their own plan.
  let rows = ((data || []) as Array<RunnerPlanRow & { week_start_date: string }>)
    .filter((r) => !r.athlete_id || ownCount || isManualPlan(r) || r.week_start_date < thisWeek);
  // A club week that was not theirs is no target (S37); whose it was unread, that week has none either.
  rows = await withoutClubWeeksNotTheirs(supabase as ReturnType<typeof createServerClient>, athleteId, rows)
    .catch(() => rows.filter((r) => r.athlete_id));
  if (opts.forRunner) rows = await plansForRunner(supabase as ReturnType<typeof createServerClient>, rows, athleteId, undefined, { unread: 'omit' });

  // Their own week, then the pushed row, as `/api/plans/week` picks.
  const chosen = new Map<string, any>();
  for (const row of rows) if (prefersPlan(row, chosen.get(row.week_start_date), athleteId)) chosen.set(row.week_start_date, row);

  // A runner's own chart has them as given already. For staff, a week by hand that is not known has no target.
  const picked = opts.forRunner ? [...chosen.values()] : (await pickedByHand(supabase as never, [...chosen.values()])).plans;
  for (const row of picked) {
    const breakdown = buildWeekBreakdown(row.parsed_workouts);
    const target = weekTargetRange({ hasPlan: true, ...breakdown });
    if (target) out.set(row.week_start_date, target);
  }
  return out;
}
