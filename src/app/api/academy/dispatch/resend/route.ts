import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { requireTraineeAccess } from '@/lib/academy/pairing-server';
import { paceAlertsFor } from '@/lib/academy/pace-alerts';
import { hasOwnPaces } from '@/lib/academy/own-paces';
import { ranUnclearText, stayedAnswer, takenOffAnswer } from '@/lib/watch/old-stays';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { NOTHING_LEFT_TO_SEND } from '@/lib/plans/pack-copies';
import { pushWeekToAthlete, type PushResult } from '@/lib/garmin/push-week';
import { SEND_RUNNING, SEND_RUNNING_MESSAGE } from '@/lib/watch/send-lock';
import { NO_GIVEN_WEEK, KEPT_BY_RACE, EASY_WEEK_MESSAGE, MONITOR_ONLY, MONITOR_ONLY_MESSAGE, OWN_WEEK, RACE_KEEPS_DAY, RACE_KEEPS_DAY_MESSAGE } from '@/lib/watch/send-words';
import { classifyDeliveryFailure, shouldTellAthlete } from '@/lib/garmin/delivery-failure';
import { notifyAthlete } from '@/lib/push';
import { alertAcademyWatchFailed } from '@/lib/academy/watch-failed-alert';
import { watchDisconnectedCopy } from '@/lib/notifications/copy';
import type { ParsedWorkout } from '@/lib/ai/types';
import { hasSteps, planDayKey } from '@/lib/plans/workout-parsing';
import { isCalendarDate } from '@/lib/calendar-date';
import { isManualPlan } from '@/lib/plans/scope-server';
import { givenWeekOf } from '@/lib/plans/given-plan';
import { errorCode } from '@/lib/errors/swallowed';
import { isFeatureEnabled } from '@/lib/features/server';
import { appleCandidates, deliverWeek, type DeliverWeekInput } from '@/lib/watch';
import { askForMany, type Handed } from '@/lib/watch/group-message';
import { watchMessageHeld } from '@/lib/notifications/send-approval';
import { academyWeekAsk } from '@/lib/academy/loop-notify';
import { israelToday } from '@/lib/utils';
import { firstOpenDay } from '@/lib/watch/local-day';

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
 *
 * `academy_resend_apple` (asked for whoever sends): a trainee with an Apple Watch and no Garmin too. Apple has no account to write to: the
 * week is put in the queue their iPhone collects (lib/watch/providers/apple.ts), and the answer has `queued: true`: not on the watch yet.
 * Off = 409 garmin-not-connected, as before.
 *
 * `partOfMany: true`: this one is a part of a send to more trainees ("send to everybody who is ready" is one request for each). While
 * `send_approval_gate` is on the workouts go at once and the message waits for the owner's yes, with those of the other parts, as one question:
 * `messageWaits: true` = theirs waits; `messageLost: true` = it could not be put to the owner and is not sent. Not given, or the gate off = told at once.
 *
 * `publishedOnly: true`, or the switch `resend_published_only` (asked for whoever sends) for an app that does not say it: only a week that was
 * given to the trainee goes (lib/plans/given-plan.ts). One that is saved and was not, or was taken back = 409 `week-not-given`; not known =
 * 409 `week-not-read`. An edit that waits in the plan builder beside a week that is out changes nothing: the week that is out goes. One that the
 * web planner saved over the row: what was published goes, from the week's live version; when that is not kept, 409 `week-published-unknown`.
 * Each is also in `code`, and nothing is sent or told. Neither = the saved week goes, as before.
 */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const athleteId = typeof body?.athleteId === 'string' ? body.athleteId.trim() : '';
    const weekStart = typeof body?.weekStart === 'string' ? body.weekStart : '';
    if (!athleteId || !isCalendarDate(weekStart)) {
      return NextResponse.json({ error: 'athleteId and weekStart=YYYY-MM-DD are required' }, { status: 400 });
    }
    // Refused rather than read as "no": its message would go without a yes.
    if (body?.partOfMany !== undefined && typeof body.partOfMany !== 'boolean') {
      return NextResponse.json({ error: 'partOfMany must be true or false' }, { status: 400 });
    }

    if (body?.publishedOnly !== undefined && typeof body.publishedOnly !== 'boolean') {
      return NextResponse.json({ error: 'publishedOnly must be true or false', code: 'bad_request' }, { status: 400 });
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
    // Not read who has an Apple Watch: a failure to try again, not "no watch".
    const apple = !(athlete as { garmin_auth?: unknown }).garmin_auth && await isFeatureEnabled('academy_resend_apple', caller?.athleteId, supabase).catch(() => false)
      && (await appleCandidates(supabase, [athlete as DeliverWeekInput['athlete']], { orThrow: true })).has(athleteId);
    if (!apple && !(athlete as { garmin_auth?: unknown }).garmin_auth) {
      return NextResponse.json({ error: 'garmin-not-connected' }, { status: 409 });
    }

    // Their own plan for the week, newest first — a rebuilt week inserts a new row.
    // Not a race written for them: that row holds the club's other days, and its own day is kept by the sender.
    const givenOnly = body?.publishedOnly === true || await isFeatureEnabled('resend_published_only', caller?.athleteId, supabase).catch(() => false);
    const { data: rows, error: planError } = await supabase
      .from('weekly_plans')
      .select('id, parsed_workouts, created_at, status')
      .eq('coach_id', COACH_ID)
      .eq('athlete_id', athleteId)
      .eq('week_start_date', weekStart)
      .order('created_at', { ascending: false });
    let plan = rows?.find((r) => !isManualPlan(r));
    if (planError) return NextResponse.json({ error: 'Failed to read the plan' }, { status: 500 });
    if (plan && givenOnly) {
      const theirs = (rows ?? []).filter((r) => !isManualPlan(r)).map((r) => ({ ...r, athlete_id: athleteId, week_start_date: weekStart }));
      const given = (await givenWeekOf(supabase, theirs).catch(() => null))?.get(athleteId) ?? 'unread';
      if (typeof given === 'string') {
        const { code, message } = NO_GIVEN_WEEK[given];
        return NextResponse.json({ error: code, code, message }, { status: 409 });
      }
      plan = given;
    }
    const saved = (plan?.parsed_workouts as { workouts?: ParsedWorkout[] } | null)?.workouts;
    if (!plan || !Array.isArray(saved) || saved.length === 0) {
      return NextResponse.json({ error: 'no-plan' }, { status: 409 });
    }
    const plannedWorkouts = normalizeWorkoutParts({ workouts: saved }).workouts as ParsedWorkout[];

    // A test that could not be read fails the send: without the alerts, the ones already on the watch would go.
    const paceTarget = await paceAlertsFor(athlete, supabase) && await hasOwnPaces(supabase, pair);

    const unsaid = body?.partOfMany === true && await watchMessageHeld();
    const handed: Handed[] = [];
    const input = {
      supabase,
      athlete: athlete as any,
      plannedWorkouts,
      weekStartDate: weekStart,
      planId: plan.id,
      paceTarget,
      from: 'academy-resend' as const,
      ...(unsaid ? { notify: false, hand: (message: Handed['message'], updated: boolean) => { handed.push({ message, updated, weeks: [weekStart] }); } } : {}),
    };
    const result: PushResult & { queued?: boolean } = apple ? await deliverWeek('apple', { ...input, ...(unsaid ? { unsaid } : {}) })
      : await pushWeekToAthlete({ ...input, cancelled: 'take', cleanDayOnce: true, sayHeld: true });
    const { waits, lost } = !handed.length ? { waits: new Set<string>(), lost: new Set<string>() }
      : await askForMany(supabase, handed, { packKey: `academy-resend:${weekStart}:${caller?.athleteId ?? ''}`, askAs: academyWeekAsk([weekStart]), own: { today: israelToday() } });

    // Another send for one of these days is still running (lib/watch/send-lock.ts): nothing was written, try again.
    if (result.busy) return NextResponse.json({ error: SEND_RUNNING, message: SEND_RUNNING_MESSAGE }, { status: 409 });
    // Every day of it has passed or was already run: nothing went, so it is not "sent". No `kept`: it was not a race.
    if (result.behind) return NextResponse.json({ error: RACE_KEEPS_DAY, message: result.ranUnclear?.length ? ranUnclearText(result.ranUnclear) : NOTHING_LEFT_TO_SEND.error, ...(result.ranUnclear?.length ? { days: result.ranUnclear, unclearDays: result.ranUnclear } : {}) }, { status: 409 });
    if (result.nothingSent) return NextResponse.json({ error: RACE_KEEPS_DAY, kept: KEPT_BY_RACE, message: RACE_KEEPS_DAY_MESSAGE }, { status: 409 });
    // An easy week staff gave them. In its own words: "monitoring only" is another thing.
    if (result.easyWeek) return NextResponse.json({ error: OWN_WEEK, message: EASY_WEEK_MESSAGE }, { status: 409 });
    // Marked "monitoring only": on purpose, so nobody is alerted.
    if (result.monitorOnly) return NextResponse.json({ error: MONITOR_ONLY, message: MONITOR_ONLY_MESSAGE }, { status: 409 });
    if (result.status === 'failed') {
      await alertAcademyWatchFailed({ about: athleteId, failed: 1, total: 1 });
      // The same rule as push-workouts: tell the athlete only when it is theirs to fix,
      // under the same per-week tag, so a coach pressing this four times sends it once.
      if (!apple && shouldTellAthlete(result.error)) {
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
      success: true, athleteId, weekStart, workouts: result.workoutIds?.length ?? (result.queued ? plannedWorkouts.filter((w) => hasSteps(w) && planDayKey(weekStart, w.dayOfWeek) >= firstOpenDay()
        // `sentDates` is there when a race keeps some of the days: only the others are queued.
        && (!result.sentDates || result.sentDates.includes(planDayKey(weekStart, w.dayOfWeek)))) : plannedWorkouts).length,
      ...stayedAnswer(result), ...takenOffAnswer(result.cancelledOff),
      ...(result.queued ? { queued: true } : {}), ...(waits.has(athleteId) ? { messageWaits: true } : lost.has(athleteId) ? { messageLost: true } : {}),
    });
  } catch (error) {
    console.error('Academy dispatch resend error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to resend' }, { status: 500 });
  }
}
