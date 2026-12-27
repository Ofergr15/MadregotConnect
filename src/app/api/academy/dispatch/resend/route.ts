import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { requireTraineeAccess } from '@/lib/academy/pairing-server';
import { paceAlertsFor } from '@/lib/academy/pace-alerts';
import { hasOwnPaces } from '@/lib/academy/own-paces';
import { ranUnclearText, stayedAnswer, takenOffAnswer } from '@/lib/watch/old-stays';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { NOTHING_LEFT_TO_SEND } from '@/lib/plans/pack-copies';
import { pushWeekToAthlete } from '@/lib/garmin/push-week';
import { SEND_RUNNING, SEND_RUNNING_MESSAGE } from '@/lib/watch/send-lock';
import { KEPT_BY_RACE, MONITOR_ONLY, MONITOR_ONLY_MESSAGE, RACE_KEEPS_DAY, RACE_KEEPS_DAY_MESSAGE } from '@/lib/watch/send-words';
import { classifyDeliveryFailure, shouldTellAthlete } from '@/lib/garmin/delivery-failure';
import { notifyAthlete } from '@/lib/push';
import { alertAcademyWatchFailed } from '@/lib/academy/watch-failed-alert';
import { watchDisconnectedCopy } from '@/lib/notifications/copy';
import type { ParsedWorkout } from '@/lib/ai/types';
import { isCalendarDate } from '@/lib/calendar-date';
import { isManualPlan } from '@/lib/plans/scope-server';

export const dynamic = 'force-dynamic';
// One athlete's week: two serial Garmin calls per workout plus a read-back.
export const maxDuration = 120;

/**
 * POST /api/academy/dispatch/resend { athleteId, weekStart } — "לשלוח שוב".
 *
 * Re-pushes ONE trainee's OWN saved plan for ONE week onto their Garmin account. The
 * plans screen and the watches screen list who did not get their week; this is the
 * button beside each name.
 *
 * Scope is `requireTraineeAccess`: the academy manager, or the trainee's own dedicated
 * coach — not any staff account, which is what `push-workouts` accepts. That route takes
 * arbitrary workouts in the body; this one takes none. What is pushed is read here, from
 * the trainee's individual `weekly_plans` row for that week, so the only thing a caller
 * chooses is whose week and which week.
 *
 * Pace-zone ALERTS: the planner may veto them per push (a trainee whose paces it could not
 * resolve), and that veto is not stored on the plan. So a resend is conservative: alerts
 * only when the trainee's watch is to beep at all (pace-alerts.ts), AND a goal band, a personal
 * offset or a test to price the paces from (own-paces.ts). Without any, the written paces are somebody else's
 * and an alarm set to them is worse than none — the rule `materialiseWeek` applies.
 */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const athleteId = typeof body?.athleteId === 'string' ? body.athleteId.trim() : '';
    const weekStart = typeof body?.weekStart === 'string' ? body.weekStart : '';
    if (!athleteId || !isCalendarDate(weekStart)) {
      return NextResponse.json({ error: 'athleteId and weekStart=YYYY-MM-DD are required' }, { status: 400 });
    }

    const { denied, caller, pair } = await requireTraineeAccess(request, athleteId);
    if (denied) return denied;
    if (!pair?.isAcademy) return NextResponse.json({ error: 'not-academy' }, { status: 409 });

    const supabase = createServerClient();
    const { data: athlete, error: athleteError } = await supabase
      .from('athletes')
      .select('id, name, garmin_auth, is_academy, group_id, groups!group_id(pace_profile)')
      .eq('id', athleteId)
      .eq('coach_id', COACH_ID)
      .eq('status', 'active')
      .maybeSingle();
    if (athleteError) return NextResponse.json({ error: 'Failed to read the athlete' }, { status: 500 });
    if (!athlete) return NextResponse.json({ error: 'not-active' }, { status: 409 });
    if (!(athlete as { garmin_auth?: unknown }).garmin_auth) {
      return NextResponse.json({ error: 'garmin-not-connected' }, { status: 409 });
    }

    // Their own plan for the week, newest first — a rebuilt week inserts a new row.
    // Not a race written for them: that row holds the club's other days, and its own day is kept by the sender.
    const { data: rows, error: planError } = await supabase
      .from('weekly_plans')
      .select('id, parsed_workouts, created_at')
      .eq('coach_id', COACH_ID)
      .eq('athlete_id', athleteId)
      .eq('week_start_date', weekStart)
      .order('created_at', { ascending: false });
    const plan = rows?.find((r) => !isManualPlan(r));
    if (planError) return NextResponse.json({ error: 'Failed to read the plan' }, { status: 500 });
    const saved = (plan?.parsed_workouts as { workouts?: ParsedWorkout[] } | null)?.workouts;
    if (!plan || !Array.isArray(saved) || saved.length === 0) {
      return NextResponse.json({ error: 'no-plan' }, { status: 409 });
    }
    const plannedWorkouts = normalizeWorkoutParts({ workouts: saved }).workouts as ParsedWorkout[];

    // A test that could not be read fails the send: without the alerts, the ones already on the watch would go.
    const paceTarget = await paceAlertsFor(athlete, supabase) && await hasOwnPaces(supabase, pair);

    const result = await pushWeekToAthlete({
      supabase,
      athlete: athlete as any,
      plannedWorkouts,
      weekStartDate: weekStart,
      planId: plan.id,
      paceTarget,
      from: 'academy-resend',
      cancelled: 'take',
      cleanDayOnce: true,
      sayHeld: true,
    });

    // Another send for one of these days is still running (lib/watch/send-lock.ts): nothing was written, try again.
    if (result.busy) return NextResponse.json({ error: SEND_RUNNING, message: SEND_RUNNING_MESSAGE }, { status: 409 });
    // Every day of it has passed or was already run: nothing went, so it is not "sent". No `kept`: it was not a race.
    if (result.behind) return NextResponse.json({ error: RACE_KEEPS_DAY, message: result.ranUnclear?.length ? ranUnclearText(result.ranUnclear) : NOTHING_LEFT_TO_SEND.error, ...(result.ranUnclear?.length ? { days: result.ranUnclear, unclearDays: result.ranUnclear } : {}) }, { status: 409 });
    if (result.nothingSent) return NextResponse.json({ error: RACE_KEEPS_DAY, kept: KEPT_BY_RACE, message: RACE_KEEPS_DAY_MESSAGE }, { status: 409 });
    // Marked "monitoring only": on purpose, so nobody is alerted.
    if (result.monitorOnly) return NextResponse.json({ error: MONITOR_ONLY, message: MONITOR_ONLY_MESSAGE }, { status: 409 });
    if (result.status === 'failed') {
      await alertAcademyWatchFailed({ about: athleteId, failed: 1, total: 1 });
      // The same rule as push-workouts: tell the athlete only when it is theirs to fix,
      // under the same per-week tag, so a coach pressing this four times sends it once.
      if (shouldTellAthlete(result.error)) {
        try {
          await notifyAthlete({
            athleteId,
            kind: 'watch_disconnected',
            copy: watchDisconnectedCopy,
            url: '/dashboard/profile?tab=datasource',
            tag: `watch-disconnected-${athleteId}-${weekStart}`,
            category: 'workouts',
          });
        } catch {
          // best effort
        }
      }
      return NextResponse.json(
        { error: 'push-failed', blame: classifyDeliveryFailure(result.error), detail: result.error ?? null },
        { status: 502 },
      );
    }
    return NextResponse.json({
      success: true, athleteId, weekStart, workouts: result.workoutIds?.length ?? plannedWorkouts.length,
      ...stayedAnswer(result), ...takenOffAnswer(result.cancelledOff),
    });
  } catch (error) {
    console.error('Academy dispatch resend error:', error);
    return NextResponse.json({ error: 'Failed to resend' }, { status: 500 });
  }
}
