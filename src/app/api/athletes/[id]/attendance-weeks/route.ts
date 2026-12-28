import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireCallerForAthlete } from '@/lib/auth/self-or-staff';
import { COACH_ID } from '@/lib/constants';
import { israelToday, planWeekStartOf } from '@/lib/utils';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import { clubWeekRuleOn, loadNoClubWeek } from '@/lib/plans/club-week';
import { planRowsFilter, prefersPlan } from '@/lib/plans/scope';
import { academyOnlyReader, ownPlanRowsCount, withoutOwnRows } from '@/lib/plans/scope-server';
import { loadPackLanes } from '@/lib/groups/pack-history';
import { breakdownForLane } from '@/lib/plans/lane-breakdown';
import type { Lane } from '@/lib/academy/group-lane';
import { attendanceDayCounts, attendanceSeries, attendanceWeekStarts, attendanceWeeksParam, dayOfWorkoutKey } from '@/lib/profile/attendance-weeks';
import { loadJoinedOn } from '@/lib/athletes/joined';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

type PlanRow = { id: string; week_start_date: string; parsed_workouts: unknown; status: string | null; created_at: string | null; athlete_id: string | null };

// GET /api/athletes/[id]/attendance-weeks?weeks=4|12|26 — Profile v5 (45.5), סקירה "הגעה לאימונים".
//
// The athlete themself, staff or a super user (requireCallerForAthlete): one member's own
// plan and runs, nobody else's. Per plan week (Sunday): the training days of the member's
// plan (their own row, else the club plan cut to the pack lane they were in that week;
// published rows only, drafts never count) and how many of them their runs were matched to.
// Days before the member joined are not theirs, unless they did the workout. See lib/profile/attendance-weeks.ts for the averages.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { denied } = await requireCallerForAthlete(request, id);
  if (denied) return denied;

  try {
    const weeks = attendanceWeeksParam(new URL(request.url).searchParams.get('weeks'));
    const currentWeek = planWeekStartOf(israelToday());
    const starts = attendanceWeekStarts(currentWeek, weeks);
    const supabase = createServerClient();

    const [{ data: plansRaw, error }, own, noClub, academyOnly, laneOn, joined] = await Promise.all([
      supabase.from('weekly_plans')
        .select('id, week_start_date, parsed_workouts, status, created_at, athlete_id')
        .eq('coach_id', COACH_ID)
        .or(planRowsFilter(id))
        .gte('week_start_date', starts[0])
        .lte('week_start_date', currentWeek)
        .in('status', [...PLAN_STATUSES]),
      ownPlanRowsCount(id),
      loadNoClubWeek(supabase, [id], { whenAsked: true }),
      clubWeekRuleOn(starts[0]) ? false : academyOnlyReader(id),
      loadPackLanes(supabase, [id]),
      loadJoinedOn(supabase as never, id),
    ]);
    if (error) throw error;
    // The club's week counts only when it was theirs THAT week (club-week.ts): today's pack says nothing about a past one.
    // A week before that rule keeps the percentage it was shown with, which did go by today's pack; somebody whose plan is outside the system has none of the club's.
    const notTheirs = (week: string) => noClub(id, week) || (!clubWeekRuleOn(week) && academyOnly);
    const rows = withoutOwnRows((plansRaw || []) as PlanRow[], own).filter((r) => r.athlete_id || !notTheirs(String(r.week_start_date).slice(0, 10)));

    // One plan per week, by the same preference every plan screen uses (own row first).
    const byWeek = new Map<string, PlanRow>();
    for (const r of [...rows].sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')))) {
      if (prefersPlan(r, byWeek.get(r.week_start_date), id)) byWeek.set(r.week_start_date, r);
    }
    const weekOfPlan = new Map(rows.map((r) => [r.id, r.week_start_date]));
    const attended = new Map<string, number>();
    const doneDays = new Map<string, Set<number>>();
    if (weekOfPlan.size) {
      const { data: matches, error: mErr } = await supabase.from('activity_plan_matches')
        .select('weekly_plan_id, workout_key')
        .eq('athlete_id', id)
        .in('weekly_plan_id', [...weekOfPlan.keys()]);
      if (mErr) throw mErr;
      const keys = new Map<string, Set<string>>();
      for (const m of (matches || []) as Array<{ weekly_plan_id: string; workout_key: string }>) {
        const week = weekOfPlan.get(m.weekly_plan_id);
        if (!week) continue;
        (keys.get(week) ?? keys.set(week, new Set()).get(week)!).add(m.workout_key);
      }
      for (const [week, set] of keys) {
        attended.set(week, set.size);
        doneDays.set(week, new Set([...set].map(dayOfWorkoutKey).filter((d): d is number => d !== null)));
      }
    }
    // The series caps `attended` at `planned`: a week that was not theirs has neither.
    const planned = new Map<string, number>();
    for (const [week, plan] of byWeek) {
      const counts = attendanceDayCounts(joined, week, doneDays.get(week) ?? new Set());
      planned.set(week, breakdownForLane(plan, laneOn(id, week) as Lane, [])?.dailyDistances.filter((d) => d.max > 0 && counts(d.dayOfWeek)).length ?? 0);
    }

    return NextResponse.json({ athleteId: id, ...attendanceSeries({ currentWeek, weeks, planned, attended }) });
  } catch (err) {
    console.error('[attendance-weeks] failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to load'), { status: 500 });
  }
}
