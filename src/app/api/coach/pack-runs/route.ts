import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { staffAthleteScope } from '@/lib/academy/staff-scope';
import { isFeatureEnabled } from '@/lib/features/server';
import { loadPackRuns } from '@/lib/coach/pack-runs';
import { isCalendarDate } from '@/lib/calendar-date';
import { internalErrorBody } from '@/lib/api-error';
import { reportRouteError } from '@/lib/sentry/report-route-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// GET /api/coach/pack-runs?pack=<groups.id>&date=YYYY-MM-DD
//
// The day's workout of a whole pack: each runner's run with the watch's own steps and laps (lib/coach/pack-runs.ts).
//
// Staff only (requireStaffCaller), and only the runners the caller may already read in a club-wide list (`staffAthleteScope`). They
// already read the same of each runner on the run page. Behind `native_pack_vs_plan` (off by default): 404 while it is off for the caller.
export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (!(await isFeatureEnabled('native_pack_vs_plan', caller.athleteId).catch(() => false))) {
    return NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });
  }
  try {
    const params = new URL(request.url).searchParams;
    const date = params.get('date') || '';
    if (!isCalendarDate(date)) return NextResponse.json({ error: 'date must be YYYY-MM-DD', code: 'bad_request' }, { status: 400 });
    const pack = params.get('pack') || '';
    if (!/^[0-9a-zA-Z-]{1,64}$/.test(pack)) return NextResponse.json({ error: 'bad pack', code: 'bad_request' }, { status: 400 });
    const db = createServerClient();
    const scope = await staffAthleteScope(db, caller, { orThrow: true });
    return NextResponse.json(await loadPackRuns(db, { pack, date, scope }), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('[coach/pack-runs] failed:', errorCode(error));
    reportRouteError('coach/pack-runs', error);
    return NextResponse.json(internalErrorBody('Failed to load the pack'), { status: 500 });
  }
}
