import { callerMaySeePain } from '@/lib/feedback/pain-server';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { staffAthleteScope } from '@/lib/academy/staff-scope';
import { isFeatureEnabled } from '@/lib/features/server';
import { MONTH_RE, computeRunnerMonth } from '@/lib/coach/runner-month';
import { internalErrorBody } from '@/lib/api-error';
import { reportRouteError } from '@/lib/sentry/report-route-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const ID_RE = /^[0-9a-zA-Z-]{1,64}$/;

// GET /api/coach/athlete/[id]/month?month=YYYY-MM
//
// TP-VS-MADREGOT §2 rank 3 (F-09): one club runner's month for staff — every day of the
// plan weeks the month touches, planned vs done, coloured like the compliance grid
// (lib/coach/runner-month.ts), a totals line per week and a count line for the month.
//
// Staff only (requireStaffCaller), and only a runner the caller may already read in a
// club-wide list (`staffAthleteScope`: club staff everyone, an academy manager the academy,
// an academy coach their own trainees). An id outside the scope is refused BEFORE any read
// of that runner. The fields are the ones the roster and the grid already give staff.
// Each day also has `runs: [{ id, km }]`, earliest first: the runs to open (/api/activities/details?activityId=<id>, whose
// own rules still decide what is shown of one). Empty = no run. Plans, packs, runs, matches or who is a
// youth not read = a 500, never a month with nothing in it. As on the grid, academy settings and the pace band fall back to
// their defaults (a colour can differ), and availability to active.
// With `native_month_plan_vs_run` on for the caller (item 151), for the plan beside the run. All optional, seconds and sec/km; what
// is not known or may not be shown to this caller is absent, with no reason:
//   a planned day and each of its `sameDay`: plannedSec, plannedMinSec / plannedMaxSec (a range the coach wrote), plannedPace,
//   plannedPaceMin / plannedPaceMax (one band for all the work), actualSec, actualPace (only of a workout of one pace throughout);
//   each of `runs`: durationSec, pace (the run's average). A hidden pace and a run marked "רק אני": as on the run's own page
//   (lib/coach/runner-month-numbers.ts). Off, or not known = none of these fields.
// Behind `coach_runner_month` (off by default): 404 while it is off for the caller.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (!(await isFeatureEnabled('coach_runner_month', caller.athleteId).catch(() => false))) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  try {
    const { id } = await params;
    if (!ID_RE.test(id || '')) return NextResponse.json({ error: 'bad id' }, { status: 400 });
    const month = new URL(request.url).searchParams.get('month') || '';
    if (month && !MONTH_RE.test(month)) {
      return NextResponse.json({ error: 'month must be YYYY-MM' }, { status: 400 });
    }
    const db = createServerClient();
    const scope = await staffAthleteScope(db, caller, { orThrow: true });
    if (scope && !scope.has(id)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    const kind = !!(await callerMaySeePain(db, caller, id).catch(() => null));
    const numbers = await isFeatureEnabled('native_month_plan_vs_run', caller.athleteId).catch(() => false);
    const body = await computeRunnerMonth(db, { athleteId: id, month: month || null, scope, ...(kind ? { kind } : {}), ...(numbers ? { numbers: caller } : {}) });
    if (!body) return NextResponse.json({ error: 'Athlete not found' }, { status: 404 });
    return NextResponse.json(body, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('[coach/athlete/month] failed:', errorCode(error));
    reportRouteError('coach/athlete/month', error);
    return NextResponse.json(internalErrorBody('Failed to load the month'), { status: 500 });
  }
}
