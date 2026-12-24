import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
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
import { countPlanWorkouts, type DispatchRosterEntry } from '@/lib/academy/week-status';
import { coachIdsByTrainee, coachesTrainee } from '@/lib/academy/trainee-coaches';

import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
import { internalErrorBody } from '@/lib/api-error';
import { isCalendarDate } from '@/lib/calendar-date';
import { isManualPlan } from '@/lib/plans/scope-server';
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
    const ROSTER = 'id, name, is_academy, academy_coach_id, garmin_auth:has_garmin';
    let healthUnknown = false;
    // The fallback select is a narrower shape: the health stamps are simply absent.
    type RosterRow = {
      id: string;
      name?: string | null;
      is_academy?: boolean | null;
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
    const academyRoster = (rosterRows || []).filter(a => a.is_academy);
    const coachMap = isManager ? null : await coachIdsByTrainee(supabase, undefined, academyRoster);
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
        scope: isManager ? 'academy' : 'coach',
        ...(healthUnknown ? { healthUnknown: true } : {}),
      });
    }

    const ids = athletes.map(a => a.id);

    // `device_confirmed_at` arrives with migration 092 (applied), but the same
    // graceful-degradation rule as everywhere else: without it nothing can be
    // `ran_from_it`, which is a weaker screen and not a broken one.
    const DELIVERY = 'athlete_id, workout_date, status, error_message, garmin_workout_id, created_at';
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
    const confirmed = await week(`${DELIVERY}, device_confirmed_at`);
    if (isMissingColumn(confirmed.error, 'device_confirmed_at')) {
      const withoutConfirmation = await week(DELIVERY);
      if (withoutConfirmation.error) {
        return NextResponse.json({ error: 'Failed to read the deliveries' }, { status: 500 });
      }
      deliveryRows = withoutConfirmation.data as unknown[];
    } else if (confirmed.error) {
      return NextResponse.json({ error: 'Failed to read the deliveries' }, { status: 500 });
    } else {
      deliveryRows = confirmed.data as unknown[];
    }

    // Which days a run was recorded at all — the ONLY thing separating "ran it
    // freestyle" from "did not run". Read a day wide on each side because
    // `start_time` is the athlete's own wall clock stored in a TIMESTAMPTZ (see
    // lib/utils.ts), so a 06:00 Sunday run and the Sunday boundary do not line up
    // in UTC; the day key itself comes from the timestamp's own first ten
    // characters, exactly as `garmin/workout-id-backfill.ts` reads it.
    const { data: activityRows, error: activityError } = await supabase
      .from('athlete_activities')
      .select('athlete_id, start_time').or(RUNS_ONLY_OR)
      .in('athlete_id', ids)
      .gte('start_time', `${weekStart}T00:00:00`)
      .lt('start_time', `${addDaysToDateStr(end, 1)}T00:00:00`);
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
    const plansRes = await supabase
      .from('weekly_plans')
      .select('athlete_id, parsed_workouts, created_at')
      .eq('week_start_date', weekStart)
      .in('athlete_id', ids)
      .order('created_at', { ascending: false });
    const planWorkouts = new Map<string, number>();
    if (!plansRes.error) {
      for (const p of (plansRes.data || []) as Array<{ athlete_id: string; parsed_workouts: unknown }>) {
        if (!planWorkouts.has(p.athlete_id) && !isManualPlan(p)) planWorkouts.set(p.athlete_id, countPlanWorkouts(p.parsed_workouts));
      }
    }
    const roster: DispatchRosterEntry[] = athletes.map(a => ({
      athleteId: a.id,
      name: a.name,
      hasGarmin: hasGarminById.get(a.id) ?? false,
      connection: a.connection,
      planWorkouts: plansRes.error ? null : (planWorkouts.get(a.id) ?? 0),
    }));

    const report = buildDispatchReport({
      athletes,
      deliveries: (deliveryRows || []) as DeliveryRow[],
      activityDays,
      today: israelToday(),
    });

    return NextResponse.json({
      weekStart,
      ...report,
      roster,
      scope: isManager ? 'academy' : 'coach',
      ...(healthUnknown ? { healthUnknown: true } : {}),
    });
  } catch (err: unknown) {
    console.error('GET /api/academy/dispatch error:', err);
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
