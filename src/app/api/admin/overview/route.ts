import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { requireStaff, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isAdminCaller } from '@/lib/auth/require-admin';
import { feedbackLeftOut } from '@/lib/moderation/reporter';
import { NOT_DELETION } from '@/lib/account/request-line';
import { COACH_ID } from '@/lib/constants';
import { getPlanWeekStart, israelDateAnchor, israelToday, toISODate, weekStartOn } from '@/lib/utils';
import { REPORT_RUN_TYPES, runDateOf } from '@/lib/reports/last-7-days';
import { summariseClubWeek } from '@/lib/admin/club-week';
import { waitingCount } from '@/lib/result-approval/notify';
import { fetchAppOpens } from '@/lib/analytics/posthog-server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// ═════════════════════════════════════════════════════════════════════════════
// GET /api/admin/overview — everything the admin control room shows, in ONE
// request.
//
// The admin's home page used to be the athlete home page with a coach strip
// bolted on top: it opened with a greeting and this account's own weekly
// kilometres, streak and records. That is the wrong first screen for the person
// who runs the club — the questions they open the app with are "who is waiting
// for me", "is anything broken" and "is next week published", none of which were
// anywhere on it. Personal training now lives on the Profile tab (which already
// holds the km table, the runs and the records) and this route feeds the screen
// that replaced it.
//
// ONE endpoint rather than six, deliberately: per-page API fan-out is a live
// performance problem in this app, and a control room whose numbers arrive in
// six separate waves reads as broken even when it isn't. Everything below is a
// COUNT (`head: true`) — no rows travel over the wire, so the payload is a few
// hundred bytes however big the club gets.
//
// Every count that depends on a hand-applied migration degrades to `null`
// instead of failing the request: migrations here are pasted into the Supabase
// SQL editor by hand, so "the table isn't there yet" is a normal state, and one
// missing column must not blank the whole screen. The UI hides a null row.
// ═════════════════════════════════════════════════════════════════════════════

/**
 * The admin account is not a member (#70): it doesn't run, so counting it made
 * "active members" and "unfinished setup" each one too high, forever. `.or` and
 * not `.neq`, because `neq` drops rows whose role is NULL.
 */
const NOT_ADMIN = 'role.is.null,role.neq.admin';

export async function GET(request: Request) {
  try {
    const denied = await requireStaff(request);
    if (denied) return denied;
    const { caller } = await resolveVerifiedCaller(request);
    const seesAll = isAdminCaller(caller);

    const supabase = createServerClient();
    const freshReports = supabase.from('feedback').select('id', { count: 'exact', head: true }).or('status.is.null,status.eq.new');

    // The plan week the club is currently training to, and the one after it —
    // "is next week published yet" is the single most time-sensitive thing on
    // this screen. getPlanWeekStart rolls forward after Saturday 20:00 Israel
    // (the app previews the coming week from then), so on Saturday night this
    // correctly starts asking about the week after.
    const currentWeekStart = getPlanWeekStart(israelDateAnchor());
    const nextWeek = new Date(`${currentWeekStart}T12:00:00`);
    nextWeek.setDate(nextWeek.getDate() + 7);
    const nextWeekStart = toISODate(nextWeek);

    const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    // The club's own week for the number tiles: the Sunday calendar week, not the
    // plan week above (which rolls forward on Saturday evening). 15 days back
    // covers this week plus the same stretch of last week in any timezone.
    const today = israelToday();
    const clubWeekStart = weekStartOn(israelDateAnchor(), 0);
    const fifteenDaysAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString();

    const [
      registrations,
      reports,
      unfinished,
      nextPlan,
      athletes,
      groups,
      deliveriesTotal,
      deliveriesOk,
      deliveriesDay,
      deliveriesDayOk,
      settings,
      syncedToday,
      recentRuns,
      appOpens,
      resultApprovals,
      leftOut,
    ] = await Promise.all([
      // Migration 083. Oldest-first ordering doesn't matter for a count.
      supabase.from('signup_requests').select('id', { count: 'exact', head: true }).eq('status', 'pending'),

      // Every report in production is still `status = 'new'`, and rows written
      // before the status column existed carry NULL — which is the same thing
      // and would silently drop out of an `.eq('new')`.
      // A request to delete an account is counted for the admins only, as in the list it opens.
      seesAll ? freshReports : freshReports.or(NOT_DELETION),

      // Migration 078. Signed up but never finished setting the app up — the
      // people whose app is half-configured and who will quietly not use it.
      supabase
        .from('athletes')
        .select('id', { count: 'exact', head: true })
        .eq('coach_id', COACH_ID)
        .eq('status', 'active')
        .or(NOT_ADMIN)
        .is('onboarding_completed_at', null),

      // `status = 'pushed'` is what "published to the club" means here, same as
      // /api/plans/week reads it — a parsed-but-unpushed draft is not published.
      supabase
        .from('weekly_plans')
        .select('id', { count: 'exact', head: true })
        .eq('coach_id', COACH_ID)
        .eq('week_start_date', nextWeekStart)
        .is('athlete_id', null) // a trainee's own week is not the club's
        .eq('status', 'pushed'),

      // Ids rather than a head count: the week tiles divide by this same list,
      // so "19 of 24" and the member count can't disagree.
      supabase
        .from('athletes')
        .select('id')
        .eq('coach_id', COACH_ID)
        .eq('status', 'active')
        .or(NOT_ADMIN),

      supabase.from('groups').select('id', { count: 'exact', head: true }).eq('coach_id', COACH_ID),

      // Two counts rather than the whole status column: /api/dashboard/stats
      // computes the same rate by selecting every delivery row it can find and
      // filtering in JS, which grows with the club forever.
      supabase.from('workout_deliveries').select('id', { count: 'exact', head: true }),
      supabase.from('workout_deliveries').select('id', { count: 'exact', head: true }).eq('status', 'success'),
      // The same two for the last 24 hours: the all-time rate hardly moves on a day when nothing gets through.
      supabase.from('workout_deliveries').select('id', { count: 'exact', head: true }).gte('created_at', dayAgo),
      supabase.from('workout_deliveries').select('id', { count: 'exact', head: true }).gte('created_at', dayAgo).eq('status', 'success'),

      supabase.from('app_settings').select('key, value').eq('key', 'maintenance_mode'),

      // Not "is the integration up" — nobody can answer that from here — but
      // the observable consequence: did anything at all arrive from Garmin or
      // Strava in the last day. Zero on a weekday is the real alarm.
      supabase
        .from('athlete_activities')
        .select('id', { count: 'exact', head: true })
        .gte('created_at', dayAgo),

      // Paged: `.limit(5000)` was still cut at PostgREST's 1000 rows without a word. A
      // failed read leaves the week tiles at zero, as before, rather than failing the screen.
      fetchAllRows<{ athlete_id: string; start_time: string; distance: number | null }>((from, to) => supabase
        .from('athlete_activities')
        .select('athlete_id, start_time, distance')
        .in('activity_type', REPORT_RUN_TYPES)
        .gte('start_time', fifteenDaysAgo)
        .order('id')
        .range(from, to))
        .catch((err: unknown) => { console.error('[admin/overview] runs read failed:', errorCode(err)); return []; }),

      fetchAppOpens(15),

      // Results that wait for an admin (switch club_result_approval, off): the admins' own row, null for everybody else and when off.
      seesAll ? waitingCount(supabase) : null,

      // Content reports that are not in this person's list are not in its number.
      feedbackLeftOut(supabase, caller),
    ]);

    // A failed count is "not known" (null), never a 0 that reads as an answer. A table that is not there yet is null too.
    const count = (r: { count: number | null; error: unknown }) => (r.error ? null : (r.count ?? 0));
    const known = (r: { count: number | null; error: unknown }) => (r.error ? null : r.count);

    // Every number of the week and the member count divide by this list.
    if (athletes.error) throw athletes.error;

    const memberIds = ((athletes.data || []) as { id: string }[]).map(r => r.id);
    const week = summariseClubWeek({
      weekStart: clubWeekStart,
      today,
      memberIds,
      runs: recentRuns
        .filter(r => (r.distance ?? 0) > 0)
        .map(r => ({ athleteId: r.athlete_id, day: runDateOf(r.start_time), km: (r.distance ?? 0) / 1000 })),
      opens: appOpens,
    });

    const openReports = count(reports);
    const total = count(deliveriesTotal);
    const ok = count(deliveriesOk);
    const dayTotal = known(deliveriesDay);
    const dayOk = known(deliveriesDayOk);

    return NextResponse.json({
      // Things a person has to DO something about. Order is the order the screen
      // renders them in: whoever is waiting on a human comes before anything
      // that is merely worth knowing.
      attention: {
        pendingRegistrations: count(registrations),
        openReports: openReports == null ? null : Math.max(0, openReports - leftOut.fresh),
        resultApprovals,
        unfinishedOnboarding: count(unfinished),
        nextWeekStart,
        // Null = not read. The app then says neither.
        nextWeekPublished: nextPlan.error ? null : (nextPlan.count ?? 0) > 0,
      },
      club: {
        athleteCount: memberIds.length,
        groupCount: count(groups) ?? 0,
        deliverySuccessRate: total && ok != null ? Math.round((ok / total) * 100) : null,
        // Null = nothing sent in the last 24 hours (deliveryCount24h 0) or not known (deliveryCount24h null).
        deliverySuccessRate24h: dayTotal && dayOk != null ? Math.round((dayOk / dayTotal) * 100) : null,
        deliveryCount24h: dayOk == null ? null : dayTotal,
      },
      week,
      system: {
        maintenance: (settings.data || []).some(
          (r: { key: string; value: string }) => r.key === 'maintenance_mode' && r.value === 'on',
        ),
        // False = the setting could not be read; `maintenance: false` is then a default, not an answer.
        maintenanceKnown: !settings.error,
        // Null = the count failed. 0 = nothing arrived.
        syncedLast24h: known(syncedToday),
      },
    });
  } catch (error) {
    console.error('Failed to build admin overview:', errorCode(error));
    return NextResponse.json({ error: 'Failed to build admin overview' }, { status: 500 });
  }
}
