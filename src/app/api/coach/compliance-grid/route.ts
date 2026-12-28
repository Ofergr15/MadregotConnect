import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { staffAthleteScope } from '@/lib/academy/staff-scope';
import { isFeatureEnabled } from '@/lib/features/server';
import { computeTeamGrid } from '@/lib/coach/team-grid';
import { weekChoiceOf } from '@/lib/week-choice';
import { isCalendarDate } from '@/lib/calendar-date';
import { internalErrorBody } from '@/lib/api-error';
import { reportRouteError } from '@/lib/sentry/report-route-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// GET /api/coach/compliance-grid?date=YYYY-MM-DD&pack=<groups.id>[&week=plan]
//
// `week=plan` adds `runKm` to each cell: `doneKm` without the rides. The days are the same either way.
//
// TP-VS-MADREGOT §2 rank 1: the team compliance grid. Runners × the 7 days before and
// after `date` (default today), each planned session coloured green / yellow / orange /
// red / grey (lib/coach/team-grid.ts), grouped by pack.
//
// Staff only (requireStaffCaller), and only the runners the caller may already read in a
// club-wide list (`staffAthleteScope`: club staff everyone, an academy manager the
// academy, an academy coach their own trainees). The fields are the ones the roster and
// the trainee board already give staff: names, pack, planned and done km, the colour.
// Behind `coach_compliance_grid` (on by default, a row can switch it off): 404 while it is off for the caller.
export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (!(await isFeatureEnabled('coach_compliance_grid', caller.athleteId).catch(() => false))) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  try {
    const params = new URL(request.url).searchParams;
    const date = params.get('date') || '';
    if (date && !isCalendarDate(date)) {
      return NextResponse.json({ error: 'date must be YYYY-MM-DD' }, { status: 400 });
    }
    const pack = params.get('pack') || '';
    if (pack && !/^[0-9a-zA-Z-]{1,64}$/.test(pack)) {
      return NextResponse.json({ error: 'bad pack' }, { status: 400 });
    }
    const choice = weekChoiceOf(request);
    const db = createServerClient();
    const scope = await staffAthleteScope(db, caller, { orThrow: true });
    const body = await computeTeamGrid(db, { scope, center: date || null, groupId: pack || null, ...(choice.plan ? { runKm: true } : {}) });
    return NextResponse.json({ ...body, ...choice.echo }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('[coach/compliance-grid] failed:', errorCode(error));
    reportRouteError('coach/compliance-grid', error);
    return NextResponse.json(internalErrorBody('Failed to load the grid'), { status: 500 });
  }
}
