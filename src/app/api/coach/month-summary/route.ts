import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { hasRole } from '@/lib/auth/roles';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { isClubStaff, staffAthleteScope } from '@/lib/academy/staff-scope';
import { isFeatureEnabled } from '@/lib/features/server';
import { MONTH_RE } from '@/lib/coach/runner-month';
import { clubPacks, computeMonthSummary, type MonthSide } from '@/lib/coach/month-summary';
import { computeWeekSummary, isWeekStart } from '@/lib/coach/week-summary';
import { israelToday } from '@/lib/utils';
import { internalErrorBody } from '@/lib/api-error';
import { reportRouteError } from '@/lib/sentry/report-route-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// GET /api/coach/month-summary?month=YYYY-MM&side=club|academy&pack=<groups.id>
// GET /api/coach/month-summary?week=<a Sunday>&side=…&pack=…      the same answer for one week, with `week` in place of `month`
//
// The month of a coach's runners in numbers and rule-based insights (lib/coach/month-summary.ts, W1).
//   side=club     club staff (isClubStaff): every numbered pack, or one of them with `pack`
//   side=academy  an academy manager: the whole academy; an academy coach: their own trainees. `pack` is not for it (400)
// No `side` = the first one the caller has; `sides` in the answer lists them. A side the caller does not have = 403, before
// any read. No `month` = this one; a month to come = 400. With `pack`, one of fewer than 4 answers `hidden: true` with no numbers;
// without it its runners are counted and named with everybody else.
// In the club's list an academy trainee is counted, and named only to whoever runs the academy, as in the app.
// Behind `native_coach_month`, and the week behind `native_coach_week_summary` (both off by default), resolved for the caller: 404
// while it is off. A `week` that is not a Sunday, is to come, or comes with a `month` = 400.
export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const q = new URL(request.url).searchParams;
  const week = q.get('week');
  const on = week === null
    ? await isFeatureEnabled('native_coach_month', caller.athleteId).catch(() => false)
    : await isFeatureEnabled('native_coach_week_summary', caller.athleteId).catch(() => false);
  if (!on) return NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });
  if (week !== null && (!isWeekStart(week) || q.has('month'))) return NextResponse.json({ error: 'week must be the Sunday it starts on, without a month', code: 'bad_request' }, { status: 400 });
  if (week !== null && week > israelToday()) return NextResponse.json({ error: 'week is in the future', code: 'bad_request' }, { status: 400 });
  const month = q.get('month') || '';
  if (month && !MONTH_RE.test(month)) return NextResponse.json({ error: 'month must be YYYY-MM', code: 'bad_request' }, { status: 400 });
  if (month > israelToday().slice(0, 7)) return NextResponse.json({ error: 'month is in the future', code: 'bad_request' }, { status: 400 });
  const pack = q.get('pack') || '';
  if (pack && !/^[0-9a-zA-Z-]{1,64}$/.test(pack)) return NextResponse.json({ error: 'bad pack', code: 'bad_request' }, { status: 400 });

  const manager = isAcademyManager({ isSuperUser: caller.isSuperUser, role: caller.role, roles: caller.roles });
  const sides: MonthSide[] = [
    ...(isClubStaff(caller) ? ['club' as const] : []),
    ...(manager || hasRole(caller, 'academy_coach') ? ['academy' as const] : []),
  ];
  const side = (q.get('side') || sides[0]) as MonthSide | undefined;
  if (!side || !sides.includes(side)) return NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 });
  if (pack && side === 'academy') return NextResponse.json({ error: 'pack is for the club side', code: 'bad_request' }, { status: 400 });

  try {
    const db = createServerClient();
    const packs = side === 'club' ? await clubPacks(db) : [];
    if (pack && !packs.some((p) => p.id === pack)) return NextResponse.json({ error: 'Pack not found', code: 'not_found' }, { status: 404 });
    // The academy's side of somebody who is club staff too is the academy's scope, not the club's.
    const scope = side === 'club' ? null : await staffAthleteScope(db, {
      isSuperUser: false, athleteId: caller.athleteId, role: manager ? 'academy_manager' : 'academy_coach', roles: [],
    }, { orThrow: true });
    const ask = { side, scope, groupId: pack || null, namesAcademy: manager };
    const summary = week === null ? await computeMonthSummary(db, { ...ask, month: month || null }) : await computeWeekSummary(db, { ...ask, week });
    return NextResponse.json({ side, sides, packs, pack: pack || null, ...summary }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('[coach/month-summary] failed:', errorCode(error));
    reportRouteError('coach/month-summary', error);
    return NextResponse.json(internalErrorBody(week === null ? 'Failed to load the month' : 'Failed to load the week'), { status: 500 });
  }
}
