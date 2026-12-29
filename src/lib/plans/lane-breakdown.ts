import type { ParsedWorkout } from '@/lib/ai/types';
import { laneWorkouts, type Lane } from '@/lib/academy/group-lane';
import { mergeDaySessions } from '@/lib/day-session/week-merge';
import { clubDaysByPack } from '@/lib/plans/pack-copies';
import { buildWeekBreakdown } from '@/lib/plans/workout-parsing';

/**
 * One week's breakdown for one reader's lane: their own academy row as written, else the club
 * plan cut to their lane (an empty lane reads the whole plan), with the week's one-day sessions
 * merged in. Shared by `planBreakdownFor` (lib/week-story/server.ts, the profile's plan km) and /api/dashboard/weekly's
 * `weekTarget`, so the two tabs measure the same plan (Q-208).
 */
export function breakdownForLane(
  plan: { parsed_workouts: unknown; athlete_id?: string | null } | null | undefined,
  lane: Lane | null,
  dayWorkouts: ParsedWorkout[],
) {
  if (!plan) return dayWorkouts.length ? buildWeekBreakdown({ workouts: dayWorkouts }) : null;
  let parsed = plan.parsed_workouts as Parameters<typeof buildWeekBreakdown>[0];
  if (!plan.athlete_id && lane) {
    const workouts = laneWorkouts(plan.parsed_workouts, lane);
    if (workouts.length) parsed = { workouts };
  }
  const byHand = plan.athlete_id && lane ? clubDaysByPack(plan.parsed_workouts) : null;
  if (byHand) parsed = { workouts: byHand[`group${lane as Lane}`].workouts };
  return buildWeekBreakdown(dayWorkouts.length ? mergeDaySessions(parsed, dayWorkouts, !plan.athlete_id) : parsed);
}
