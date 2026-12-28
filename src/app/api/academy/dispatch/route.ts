import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { fetchAllRows, readAllRows } from '@/lib/supabase/paginate';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { COACH_ID } from '@/lib/constants';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { addDaysToDateStr, israelToday } from '@/lib/utils';
import { connectionState, PROVIDER_HEALTH_COLUMNS_101 } from '@/lib/providers/health';
import {
  buildDispatchReport,
  slotKey,
  type DeliveryRow,
  type DispatchAthlete,
} from '@/lib/academy/dispatch';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { countPlanWorkouts } from '@/lib/academy/week-status';
import { unsentDays, type RosterWithUnsent } from '@/lib/academy/unsent-days';
import { coachIdsByTrainee, coachesTrainee } from '@/lib/academy/trainee-coaches';
import { isRosterTrainee } from '@/lib/academy/report';

import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
import { isFeatureEnabled } from '@/lib/features/server';
import { internalErrorBody } from '@/lib/api-error';
import { isCalendarDate } from '@/lib/calendar-date';
import { isManualPlan } from '@/lib/plans/scope-server';
import { personalDates } from '@/lib/plans/personal-week';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { extractWorkouts, hasSteps } from '@/lib/plans/workout-parsing';
import { watchName } from '@/lib/garmin/converter';
import { notPackSend } from '@/lib/watch/pack-row';
import { errorCode } from '@/lib/errors/swallowed';
import { givenWeekOf, type NoGivenWeek } from '@/lib/plans/given-plan';
import { markStops, monitorOnlyOf } from '@/lib/watch/monitor-only';
export const dynamic = 'force-dynamic';

/**
 * GET /api/academy/dispatch?weekStart=YYYY-MM-DD — "did the week reach the watches?"
 *
 * STAFF ONLY, and scoped exactly as `/api/academy/threads/inbox` is: a manager sees
 * every pair because that is the job, a coach sees only their own trainees.
 * Enforced here rather than in the component, because this payload names every
 * trainee and their connection health — a coach filtering client-side would still
 * have been handed the whole academy.
 *
 * The verdicts are NOT computed here. `buildDispatchReport` is pure and tested,
 * and it is where the one distinction that matters lives: an athlete whose
 * activities are not reaching us is reported `blind`, never `no_run`. This route
 * assembles the three inputs that decision needs and hands them over.
 *
 * `?publishedOnly=1`, or the switch `resend_published_only` (asked for the caller): a saved week counts only when it was given to the trainee, by the
 * rule of `dispatch/resend` with `publishedOnly`. The answer then has `publishedOnly: true`; whoever has a saved week that was not given has
 * `planWorkouts: 0`, `sendableWorkouts: 0` and `weekNotGiven: true`, and where it is not known the counts are null. Neither = as before.
 */

/** Sun→Sat, matching every other week in this app. */
const weekEnd = (weekStart: string) => addDaysToDateStr(weekStart, 6);

export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.isSuperUser && !caller.isStaff) {
      return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
    }
    const url = new URL(request.url);
    // `?scope=coach` narrows a manager in their coach view to their own trainees (launch N19).
    const isManager = isAcademyManager(caller) && url.searchParams.get('scope') !== 'coach';
    const weekStart = url.searchParams.get('weekStart') || '';
    if (!isCalendarDate(weekStart)) {
      return NextResponse.json({ error: 'weekStart=YYYY-MM-DD is required' }, { status: 400 });
    }
    const end = weekEnd(weekStart);

    const supabase = createServerClient();

    // Migration 101 is still unapplied, and its two timestamps are the whole basis
    // of `blind`. Without them every athlete reads `unknown`, which
    // `connectionState` treats as healthy on purpose — so the screen degrades to
    // "we can see everyone", which is what this app claimed before 101 existed
    // rather than a fresh deploy accusing the academy of broken watches. Reported
    // as `healthUnknown` so the UI can say which of the two it is showing.
    const ROSTER = 'id, name, is_academy, approved, status, academy_coach_id, garmin_auth:has_garmin';
    let healthUnknown = false;
    // The fallback select is a narrower shape: the health stamps are simply absent.
    type RosterRow = {
      id: string;
      name?: string | null;
      is_academy?: boolean | null;
      approved?: boolean | null;
      status?: string | null;
      academy_coach_id?: string | null;
      garmin_auth?: boolean | null;
      garmin_last_sync_at?: string | null;
      garmin_auth_failed_at?: string | null;
    };
    let rosterRows: RosterRow[] | null = null;
    const withHealth = await supabase
      .from('athletes')
      .select(`${ROSTER}, ${PROVIDER_HEALTH_COLUMNS_101}`)
      .eq('coach_id', COACH_ID);
    if (withHealth.error) {
      healthUnknown = true;
      const fallback = await supabase.from('athletes').select(ROSTER).eq('coach_id', COACH_ID);
      if (fallback.error) {
        return NextResponse.json({ error: 'Failed to read the roster' }, { status: 500 });
      }
      rosterRows = fallback.data as unknown as RosterRow[] | null;
    } else {
      rosterRows = withHealth.data as unknown as RosterRow[] | null;
    }

    // Any coach of a shared trainee sees them (lib/academy/trainee-coaches.ts).
    const academyRoster = (rosterRows || []).filter(isRosterTrainee);
    const coachMap = isManager ? null : await coachIdsByTrainee(supabase, undefined, academyRoster, { orThrow: true });
    const athletes: DispatchAthlete[] = academyRoster
      .filter(a => !coachMap || coachesTrainee(coachMap, a.id, caller.athleteId))
      .map(a => ({
        id: a.id,
        name: a.name || a.id,
        // Garmin only. Strava never carries a workout id, so a Strava-only athlete
        // can never confirm a dispatch — which `connectionState` reports as `none`,
        // and `buildDispatchReport` then keeps out of the "skipped it" bucket.
        connection: connectionState({
          hasAuth: !!a.garmin_auth,
          lastSyncAt: a.garmin_last_sync_at,
          authFailedAt: a.garmin_auth_failed_at,
        }),
      }));

    // The roster itself, beside the verdicts: the report only has rows for slots that were
    // pushed, so a trainee whose week was never sent — or never built — is not in it at all.
    // "Who has no plan yet" and "whose plan never left" are exactly the people the plans
    // screen exists to list, so the roster says, per trainee, whether Garmin is linked and
    // how many workouts their OWN plan for this week holds. Never the credential itself.
    const hasGarminById = new Map<string, boolean>(
      (rosterRows || []).map(a => [a.id, !!a.garmin_auth]),
    );

    if (athletes.length === 0) {
      // A real pre-launch empty state, not an error: as of this build exactly one
      // athlete is `is_academy`, so a coach with no trainees assigned sees nothing.
      return NextResponse.json({
        weekStart,
        rows: [],
        summary: { onAccount: 0, ranFromIt: 0, unconfirmed: 0, blind: 0 },
        needsAttention: [],
        roster: [],
        ...(url.searchParams.get('publishedOnly') === '1' ? { publishedOnly: true } : {}),
        scope: isManager ? 'academy' : 'coach',
        ...(healthUnknown ? { healthUnknown: true } : {}),
      });
    }

    const ids = athletes.map(a => a.id);

    // `device_confirmed_at` arrives with migration 092 (applied), but the same
    // graceful-degradation rule as everywhere else: without it nothing can be
    // `ran_from_it`, which is a weaker screen and not a broken one.
    const DELIVERY = 'athlete_id, plan_id, workout_date, status, error_message, garmin_workout_id, created_at';
    // Paged: every re-send is another row, and a delivery past the cap reads as "never sent".
    const week = (columns: string) => fetchAllRows<unknown>((from, to) => supabase
      .from('workout_deliveries')
      .select(columns)
      .in('athlete_id', ids)
      .gte('workout_date', weekStart)
      .lte('workout_date', end)
      .order('id')
      .range(from, to))
      .then((data) => ({ data, error: null as unknown }), (error: unknown) => ({ data: null, error }));

    let deliveryRows: unknown[] | null = null;
    /** `watch_second_workout`: of two workouts on a day, one with no record is seen as well. Not read = by day, as before. */
    const second = !!caller.athleteId && await isFeatureEnabled('watch_second_workout', caller.athleteId, supabase).catch(() => false);
    // With it, the name each workout went to the watch under.
    const confirmed = await week(`${DELIVERY}, workout_key, device_confirmed_at${second ? ', workout_name:workout_data->>workoutName' : ''}`);
    if (isMissingColumn(confirmed.error, 'device_confirmed_at')) {
      const withoutConfirmation = await week(DELIVERY);
      if (withoutConfirmation.error) {
        return NextResponse.json({ error: 'Failed to read the deliveries' }, { status: 500 });
      }
      deliveryRows = withoutConfirmation.data as unknown[];
    } else if (confirmed.error) {
      return NextResponse.json({ error: 'Failed to read the deliveries' }, { status: 500 });
    } else {
      deliveryRows = ((confirmed.data ?? []) as Array<{ workout_key?: string | null }>).filter(notPackSend);
    }

    // Which days a run was recorded at all — the ONLY thing separating "ran it
    // freestyle" from "did not run". Read a day wide on each side because
    // `start_time` is the athlete's own wall clock stored in a TIMESTAMPTZ (see
    // lib/utils.ts), so a 06:00 Sunday run and the Sunday boundary do not line up
    // in UTC; the day key itself comes from the timestamp's own first ten
    // characters, exactly as `garmin/workout-id-backfill.ts` reads it.
    const { data: activityRows, error: activityError } = await readAllRows<{ athlete_id: string; start_time: string | null }>((from, to) => supabase
      .from('athlete_activities')
      .select('athlete_id, start_time').or(RUNS_ONLY_OR)
      .in('athlete_id', ids)
      .gte('start_time', `${weekStart}T00:00:00`)
      .lt('start_time', `${addDaysToDateStr(end, 1)}T00:00:00`)
      .order('id').range(from, to));
    if (activityError) {
      return NextResponse.json({ error: 'Failed to read the activities' }, { status: 500 });
    }
    const activityDays = new Set(
      ((activityRows || []) as Array<{ athlete_id: string; start_time: string | null }>).map(a => slotKey(a.athlete_id, String(a.start_time || '').slice(0, 10))),
    );

    // Individual plans only (athlete_id set): an academy week is built per trainee, and the
    // club's shared plan is not a plan anybody built for them. Newest first, because a
    // rebuilt week inserts a new row rather than updating the old one. A failed read leaves
    // `planWorkouts` null — unknown, which the screen must not print as "no plan".
    const givenOnly = url.searchParams.get('publishedOnly') === '1' || (!!caller.athleteId && await isFeatureEnabled('resend_published_only', caller.athleteId, supabase).catch(() => false));
    const plansRes = await supabase
      .from('weekly_plans')
      .select('id, athlete_id, parsed_workouts, created_at, status')
      .eq('week_start_date', weekStart)
      .in('athlete_id', ids)
      .order('created_at', { ascending: false });
    const planWorkouts = new Map<string, number>();
    // The sender's own rule (lib/garmin/push-week.ts): a row with no steps is a rest day, and nothing is written for it.
    const ownWeeks = new Map<string, { sendable: ReturnType<typeof extractWorkouts>; savedOn: string | null }>();
    const ownPlanIds = new Set<string>();
    const held = new Map<string, Set<string>>();
    const addDay = (to: Map<string, Set<string>>, athleteId: string, day: string) =>
      to.set(athleteId, (to.get(athleteId) ?? new Set<string>()).add(day));
    /** Whose saved week is theirs; null = the rule is not asked for. */
    let givenOf: Map<string, { id: string; parsed_workouts: unknown } | NoGivenWeek> | null = null;
    const weekUnread = new Set<string>();
    if (givenOnly && !plansRes.error) {
      const theirs = ((plansRes.data || []) as Array<{ id: string; athlete_id: string; parsed_workouts: unknown; status?: string | null }>)
        .filter((p) => !isManualPlan(p)).map((p) => ({ ...p, week_start_date: weekStart }));
      givenOf = await givenWeekOf(supabase, theirs).catch((err) => {
        console.error('[academy/dispatch] which weeks were given was not read:', errorCode(err));
        return new Map(theirs.map((p) => [p.athlete_id, 'unread' as const]));
      });
      for (const [id, given] of givenOf) if (given === 'unread' || given === 'untold') weekUnread.add(id);
    }
    if (!plansRes.error) {
      for (const p of (plansRes.data || []) as Array<{ id: string; athlete_id: string; parsed_workouts: unknown; created_at: string | null }>) {
        ownPlanIds.add(p.id);
        if (isManualPlan(p)) {
          for (const day of personalDates(p, weekStart)) addDay(held, p.athlete_id, day);
          continue;
        }
        const given = givenOf?.get(p.athlete_id);
        if (given && (typeof given === 'string' || given.id !== p.id)) continue;
        if (planWorkouts.has(p.athlete_id)) continue;
        const theirs = given ? given.parsed_workouts : p.parsed_workouts; // what a send of it takes
        planWorkouts.set(p.athlete_id, countPlanWorkouts(theirs));
        const saved = new Date(p.created_at ?? '');
        ownWeeks.set(p.athlete_id, {
          sendable: extractWorkouts(theirs as never).filter(hasSteps),
          savedOn: Number.isNaN(saved.getTime()) ? null : israelToday(saved),
        });
      }
    }

    // Which days of the own week have a delivery. The club's workout on a day is not the own week's, so a
    // delivery of a plan that is nobody's (athlete_id null) does not count. Any other delivery does.
    const today = israelToday();
    const deliveries = (deliveryRows || []) as Array<DeliveryRow & { plan_id?: string | null; workout_key?: string | null }>;
    const otherPlanIds = [...new Set(deliveries.flatMap(d => (d.plan_id && ownWeeks.has(d.athlete_id) && !ownPlanIds.has(d.plan_id) ? [d.plan_id] : [])))];
    const otherPlans = otherPlanIds.length
      ? await supabase.from('weekly_plans').select('id, athlete_id').in('id', otherPlanIds)
      : { data: [], error: null };
    const clubPlanIds = new Set(
      ((otherPlans.data || []) as Array<{ id: string; athlete_id: string | null }>).filter(p => !p.athlete_id).map(p => p.id),
    );
    const recorded = new Map<string, Set<string>>();
    const keysOn = new Map<string, Map<string, Set<string | null>>>();
    /** Has a delivery whose plan was not read: nothing is said of this trainee's days. */
    const undecided = new Set<string>();
    for (const d of deliveries) {
      if (otherPlans.error && d.plan_id && !ownPlanIds.has(d.plan_id)) undecided.add(d.athlete_id);
      if (d.plan_id && clubPlanIds.has(d.plan_id)) continue;
      const day = String(d.workout_date).slice(0, 10);
      addDay(recorded, d.athlete_id, day);
      const theirs = keysOn.get(d.athlete_id) ?? new Map<string, Set<string | null>>();
      // A one-day session, or a row from before there were keys, is the whole day's.
      keysOn.set(d.athlete_id, theirs.set(day, (theirs.get(day) ?? new Set<string | null>()).add(d.plan_id ? d.workout_key ?? null : null)));
    }
    // Marked "monitoring only" (lib/watch/monitor-only.ts): their week is not to go to the watch, so none of it is unsent or failed.
    // Not read: the screen is as without the marks, and says so.
    const marked = await monitorOnlyOf(supabase, ids).catch((err) => { console.error('[academy/dispatch] who is marked was not read:', errorCode(err)); return null; });
    const daysOf = (athleteId: string) => {
      if (marked?.has(athleteId)) return { unsentDays: [], uncheckedDays: [] };
      const own = ownWeeks.get(athleteId);
      if (plansRes.error || weekUnread.has(athleteId) || (own && undecided.has(athleteId))) return { unsentDays: null, uncheckedDays: [] };
      const none = new Set<string>();
      return unsentDays({
        weekStart, today, sendable: own?.sendable ?? [], savedOn: own?.savedOn ?? null,
        recorded: recorded.get(athleteId) ?? none, held: held.get(athleteId) ?? none, ...(second ? { keysOn: keysOn.get(athleteId) } : {}),
      });
    };
    const roster: RosterWithUnsent[] = athletes.map(a => ({
      athleteId: a.id,
      name: a.name,
      hasGarmin: hasGarminById.get(a.id) ?? false,
      connection: a.connection,
      planWorkouts: plansRes.error || weekUnread.has(a.id) ? null : (planWorkouts.get(a.id) ?? 0),
      sendableWorkouts: marked?.has(a.id) ? 0 : plansRes.error || weekUnread.has(a.id) ? null : (ownWeeks.get(a.id)?.sendable.length ?? 0),
      ...daysOf(a.id),
      ...(marked?.has(a.id) ? { monitorOnly: true as const } : {}),
      ...(givenOf?.get(a.id) === 'none' ? { weekNotGiven: true as const } : {}),
    }));

    const split = new Map<string, Set<string>>();
    const names = new Map<string, string>();
    if (second) {
      for (const [athleteId, own] of ownWeeks) {
        // The keys the send itself gives them.
        const keyed = normalizeParsedWorkouts({ workouts: own.sendable }).workouts;
        for (const w of keyed) {
          if (!w.workoutKey || keyed.filter((x) => x.dayOfWeek === w.dayOfWeek).length < 2) continue;
          const slot = slotKey(athleteId, addDaysToDateStr(weekStart, w.dayOfWeek));
          addDay(split, slot, w.workoutKey);
          names.set(`${slot}:${w.workoutKey}`, watchName(w));
        }
      }
    }
    // What reached their watch before the mark stays in the report. The club's own rows only when its workouts stop too.
    const told = !marked?.size ? deliveries
      : deliveries.filter((d) => d.status === 'success' || !marked.has(d.athlete_id) || !(markStops('club') || ownPlanIds.has(d.plan_id ?? '')));
    const report = buildDispatchReport({
      athletes,
      // A send that failed early may have no name on record: then the one the week has now.
      deliveries: second ? told.map(d => ({ ...d, workout_name: d.workout_name || names.get(`${slotKey(d.athlete_id, d.workout_date)}:${d.workout_key}`) })) : told,
      split,
      activityDays,
      today,
    });

    return NextResponse.json({
      weekStart,
      ...report,
      roster,
      ...(givenOnly ? { publishedOnly: true } : {}),
      ...(marked ? {} : { monitorUnread: true }),
      scope: isManager ? 'academy' : 'coach',
      ...(healthUnknown ? { healthUnknown: true } : {}),
    });
  } catch (err: unknown) {
    console.error('GET /api/academy/dispatch error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
