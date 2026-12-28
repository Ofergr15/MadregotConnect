import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { staffAthleteScope } from '@/lib/academy/staff-scope';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { traineeIdsOfCoach } from '@/lib/academy/trainee-coaches';
import { isFeatureEnabled } from '@/lib/features/server';
import { computeWorkoutsTable, parseWorkoutsQuery } from '@/lib/coach/workouts-table';
import { israelToday } from '@/lib/utils';
import { internalErrorBody } from '@/lib/api-error';
import { reportRouteError } from '@/lib/sentry/report-route-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// GET /api/coach/workouts?from=&to=&pack=&sort=date|runner|pack|km|time|pace|hr|plan|source&dir=asc|desc&page=&pageSize=
//
// TP-VS-MADREGOT §2 rank 2: "who ran what this week" in one table (lib/coach/workouts-table.ts).
// Default range: the last 7 days to today; at most 31 days. Pages of 50 (≤ 200).
//
// Staff only (requireStaffCaller), and only the runners the caller may already read in a
// club-wide list (`staffAthleteScope`). Plan % is the feed ring's score, which staff already
// get on every club run; what a runner hid on a run (pace, HR) stays hidden here as on the feed.
// Behind `coach_workouts_table` (on by default, a row can switch it off): 404 while it is off for the caller.
export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (!(await isFeatureEnabled('coach_workouts_table', caller.athleteId).catch(() => false))) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  const q = parseWorkoutsQuery(new URL(request.url).searchParams, israelToday());
  if ('error' in q) return NextResponse.json({ error: q.error }, { status: 400 });
  try {
    const db = createServerClient();
    const scope = await staffAthleteScope(db, caller, { orThrow: true });
    // `load` keeps GET /api/academy/load's line (`mayCoach`): an academy manager / admin / the owner for everyone in
    // scope, a coach for their own trainees (and themselves), a club coach for nobody else: those rows say null.
    let loadIds: Set<string> | null = null;
    if (!isAcademyManager(caller)) {
      const mine = caller.athleteId ? await traineeIdsOfCoach(db as never, caller.athleteId, { orThrow: true }) : [];
      loadIds = new Set([...mine, ...(caller.athleteId ? [caller.athleteId] : [])]);
    }
    const body = await computeWorkoutsTable(db, q, { scope, viewerId: caller.athleteId, loadIds });
    return NextResponse.json(body, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('[coach/workouts] failed:', errorCode(error));
    reportRouteError('coach/workouts', error);
    return NextResponse.json(internalErrorBody('Failed to load workouts'), { status: 500 });
  }
}
