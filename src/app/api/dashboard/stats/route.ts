import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { hideWaiting } from '@/lib/admin/not-let-in';
import { COACH_ID } from '@/lib/constants';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { israelToday } from '@/lib/utils';
import { israelWallToUtc } from '@/lib/notifications/scheduling';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/** A count that was not read is null, never 0. The app leaves its line out for a number that is not there. */
function readCount(res: { count: number | null; error: unknown }): number | null {
  if (!res.error) return res.count ?? 0;
  console.error('Dashboard stats: a count was not read', errorCode(res.error));
  return null;
}

// GET /api/dashboard/stats — the coach hero strip's numbers. Staff-only, not
// merely member-gated: the response isn't the counts the name suggests. It also
// carries recentActivity, which is built from athlete NAMES and their join
// state ("<name> was invited", "<name> connected their Garmin"), plus the
// workout-delivery success rate. It's rendered inside `{isCoach && …}` on the
// dashboard and nowhere else, so no athlete screen loses anything.
export async function GET(request: Request) {
  try {
    const { denied, caller } = await requireStaffCaller(request);
    if (denied) return denied;

    const supabase = createServerClient();
    const DEMO_COACH_ID = COACH_ID;

    // Israel's month, not the server's: `setDate(1); setHours(0)` on Vercel's UTC clock
    // started the month 2–3 hours late (plans made just after midnight on the 1st went to
    // the previous month), and before 02:00/03:00 Israel on the 1st it was still the
    // previous month altogether.
    const [ty, tm] = israelToday().split('-').map(Number);
    const startOfMonth = new Date(israelWallToUtc(ty, tm, 1, 0, 0));

    // None of these depend on one another, so fire them all at once instead
    // of awaiting each in turn. Only the delivery success rate below genuinely
    // depends on a prior result (athleteIds), so it stays sequential.
    const [
      activeRes,
      totalRes,
      groupRes,
      planRes,
      { data: athleteIds, error: athleteIdsError },
      { data: recentPlans },
      { data: recentAthletes },
    ] = await Promise.all([
      // Get athlete count (active athletes only)
      supabase
        .from('athletes')
        .select('id', { count: 'exact', head: true })
        .eq('coach_id', DEMO_COACH_ID)
        .eq('status', 'active'),

      // Get total athlete count including invited
      supabase
        .from('athletes')
        .select('id', { count: 'exact', head: true })
        .eq('coach_id', DEMO_COACH_ID),

      // Get group count
      supabase
        .from('groups')
        .select('id', { count: 'exact', head: true })
        .eq('coach_id', DEMO_COACH_ID),

      // Get plan count (this month)
      supabase
        .from('weekly_plans')
        .select('id', { count: 'exact', head: true })
        .eq('coach_id', DEMO_COACH_ID)
        .gte('created_at', startOfMonth.toISOString()),

      // Athlete ids — needed for the delivery success rate lookup below
      supabase
        .from('athletes')
        .select('id')
        .eq('coach_id', DEMO_COACH_ID),

      // Get recent plans (last 3)
      supabase
        .from('weekly_plans')
        .select('id, week_start_date, status, created_at')
        .eq('coach_id', DEMO_COACH_ID)
        .order('created_at', { ascending: false })
        .limit(3),

      // Get recent athletes joined
      supabase
        .from('athletes')
        .select('id, name, created_at, status, approved')
        .eq('coach_id', DEMO_COACH_ID)
        .order('created_at', { ascending: false })
        .limit(2),
    ]);

    // Get delivery success rate — depends on athleteIds above, so this one
    // has to wait for it and can't join the Promise.all above.
    // Two exact counts, not the rows: a plain select stops at PostgREST's 1000-row cap
    // without a word, so the rate was taken over an arbitrary thousand deliveries.
    // Nothing sent yet (a fresh club, a new season) is "no rate", not 0%: `deliverySuccessRate`
    // is null and `deliveryCount` is 0. A 0 here read on the coach's home as "every workout
    // failed to reach the watch" (14.12 report). docs/native-contracts/dashboard-stats.md.
    let deliverySuccessRate: number | null = null;
    // Not read is neither: both are null.
    let deliveryCount: number | null = athleteIdsError ? null : 0;
    if (athleteIds && athleteIds.length > 0) {
      const athleteIdList = athleteIds.map(a => a.id);
      const [totalSent, okSent] = await Promise.all([
        supabase.from('workout_deliveries').select('id', { count: 'exact', head: true }).in('athlete_id', athleteIdList),
        supabase.from('workout_deliveries').select('id', { count: 'exact', head: true }).in('athlete_id', athleteIdList).eq('status', 'success'),
      ]);
      const total = readCount(totalSent);
      const ok = readCount(okSent);
      deliveryCount = ok == null ? null : total;
      if (total != null && total > 0 && ok != null) deliverySuccessRate = Math.round((ok / total) * 100);
    }

    // Get recent activity (last 5 events)
    const recentActivity: Array<{ type: string; description: string; timestamp: string }> = [];

    if (recentAthletes) {
      const shown = recentAthletes.some((a) => a.approved === false) ? await hideWaiting(supabase, caller, recentAthletes, (a) => a.id) : recentAthletes;
      shown.forEach(athlete => {
        recentActivity.push({
          type: athlete.status === 'invited' ? 'athlete_invited' : 'athlete_joined',
          description: athlete.status === 'invited'
            ? `${athlete.name} was invited`
            : `${athlete.name} connected their Garmin`,
          timestamp: athlete.created_at,
        });
      });
    }

    // Get recent plans pushed
    if (recentPlans) {
      recentPlans.forEach(plan => {
        if (plan.status === 'pushed') {
          recentActivity.push({
            type: 'plan_pushed',
            description: `Weekly plan pushed for ${new Date(plan.week_start_date).toLocaleDateString()}`,
            timestamp: plan.created_at,
          });
        }
      });
    }

    // Sort by timestamp and take last 5
    recentActivity.sort((a, b) =>
      new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
    );
    const topActivity = recentActivity.slice(0, 5);

    return NextResponse.json({
      athleteCount: readCount(activeRes),
      totalAthletes: readCount(totalRes),
      groupCount: readCount(groupRes),
      planCount: readCount(planRes),
      deliverySuccessRate,
      deliveryCount,
      recentPlans: recentPlans || [],
      recentActivity: topActivity,
    });
  } catch (error) {
    console.error('Dashboard stats error:', errorCode(error));
    return NextResponse.json(
      { error: 'Failed to fetch dashboard stats' },
      { status: 500 }
    );
  }
}
