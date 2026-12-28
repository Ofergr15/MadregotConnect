import { errorCode } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { withoutDraftsFor } from '@/lib/plans/scope';
import { sentGroupWeek } from '@/lib/plans/sent-version';
import { getDisplayWeekStart } from '@/lib/plans/workout-parsing';

export const dynamic = 'force-dynamic';

/**
 * GET /api/public/current-plan
 * Returns the group-wide weekly plan for the current week (Sunday-keyed) so an
 * athlete can view/copy their workouts from the profile. Read-only, group plans
 * only (athlete_id IS NULL), and only what was sent: a draft is never answered. Falls
 * back to the most recent sent plan if the current week hasn't been published yet.
 */
export async function GET() {
  try {
    const supabase = createServerClient();
    // The same "which week is it" the dashboard and the planner use: Israel time,
    // rolling to next week after Saturday 20:00. This route used to compute a
    // Sunday from the SERVER's local date, which is UTC in production — so
    // between Sunday 00:00 and 03:00 Israel it was still Saturday in UTC and this
    // endpoint answered with LAST week's plan (flagged `is_current: true`) while
    // /api/dashboard/weekly on the same screen had already moved on. The profile
    // reads this endpoint, so that mismatch is a plan you cannot find.
    const thisWeek = getDisplayWeekStart(new Date());

    const base = () =>
      supabase
        .from('weekly_plans')
        .select('week_start_date, parsed_workouts, status')
        .eq('coach_id', COACH_ID);
    type Row = { week_start_date: string; parsed_workouts: unknown; status: string | null };

    // Exact current week first. A draft is never a runner's plan (lib/plans/scope.ts), and this route is public.
    const week = await base().eq('week_start_date', thisWeek).is('athlete_id', null).order('created_at', { ascending: false });
    const rows = (week.data || []) as Row[];
    let error: unknown = week.error;
    let data: Row | null = withoutDraftsFor(rows, false)[0] ?? null;

    // The week was sent, and a later web-planner save put a draft over it: the version that was sent.
    if (!data && !error && rows.length) {
      const sent = await sentGroupWeek(supabase, thisWeek);
      if (sent) data = { week_start_date: thisWeek, parsed_workouts: sent, status: 'pushed' };
    }

    // Fallback: most recent sent plan at or before this week.
    if (!data && !error) {
      ({ data, error } = await base()
        .lte('week_start_date', thisWeek)
        .neq('status', 'draft')
        .is('athlete_id', null)
        .order('week_start_date', { ascending: false })
        .limit(1)
        .maybeSingle());
    }

    // Before the athlete_id migration the scoped reads fail on the missing column, and
    // then every row is a group week: retry unscoped. ONLY then — this used to retry on
    // any empty or failed answer, which on a timeout (or a club with no group week yet)
    // served a trainee's personal week on this public route.
    if (isMissingColumn(error, 'athlete_id')) {
      ({ data, error } = await base()
        .lte('week_start_date', thisWeek)
        .neq('status', 'draft')
        .order('week_start_date', { ascending: false })
        .limit(1)
        .maybeSingle());
    }
    if (error) throw error;

    if (!data) return NextResponse.json({ plan: null });

    return NextResponse.json({
      plan: {
        week_start_date: data.week_start_date,
        parsed_workouts: data.parsed_workouts,
        status: data.status,
        is_current: data.week_start_date === thisWeek,
      },
    });
  } catch (error: any) {
    console.error('current-plan error:', errorCode(error));
    // Public route: the detail stays in the log above, not in an anonymous response.
    return NextResponse.json({ error: 'Failed to load plan' }, { status: 500 });
  }
}
