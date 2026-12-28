import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { staffAthleteScope } from '@/lib/academy/staff-scope';
import { isFeatureEnabled } from '@/lib/features/server';
import { computeWeekKm, WEEK_KM_DEFAULT_WEEKS, WEEK_KM_MAX_WEEKS } from '@/lib/coach/week-km';
import { internalErrorBody } from '@/lib/api-error';
import { weekChoiceOf } from '@/lib/week-choice';
import { reportRouteError } from '@/lib/sentry/report-route-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// GET /api/coach/week-km?weeks=4&pack=<groups.id>[&week=plan]
//
// TP-VS-MADREGOT §2 rank 8: planned km vs done km per runner, one row per PLAN week
// (Sunday–Saturday) ending with this one (lib/coach/week-km.ts — the roster's weekTarget /
// planKm rule, so this week's numbers match the roster's).
// The weeks are Sunday weeks either way. `week=plan` adds `runKm` to each: `done` without the rides.
//
// Staff only (requireStaffCaller), runners in the caller's `staffAthleteScope`; the numbers
// are ones staff already read on the roster and /api/coach/volume. Behind `coach_week_km`
// (on by default, a row can switch it off): 404 while it is off for the caller.
export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (!(await isFeatureEnabled('coach_week_km', caller.athleteId).catch(() => false))) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  const params = new URL(request.url).searchParams;
  const raw = params.get('weeks');
  const weeks = raw == null || raw === '' ? WEEK_KM_DEFAULT_WEEKS : Number(raw);
  if (!Number.isInteger(weeks) || weeks < 1 || weeks > WEEK_KM_MAX_WEEKS) {
    return NextResponse.json({ error: `weeks must be an integer 1–${WEEK_KM_MAX_WEEKS}` }, { status: 400 });
  }
  const pack = params.get('pack') || '';
  if (pack && !/^[0-9a-zA-Z-]{1,64}$/.test(pack)) return NextResponse.json({ error: 'bad pack' }, { status: 400 });
  try {
    const choice = weekChoiceOf(request);
    const db = createServerClient();
    const scope = await staffAthleteScope(db, caller, { orThrow: true });
    const body = await computeWeekKm(db, { scope, weeks, groupId: pack || null, ...(choice.plan ? { runKm: true } : {}) });
    return NextResponse.json({ ...body, ...choice.echo }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('[coach/week-km] failed:', errorCode(error));
    reportRouteError('coach/week-km', error);
    return NextResponse.json(internalErrorBody('Failed to load week km'), { status: 500 });
  }
}
