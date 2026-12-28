import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { visibleTraineeIds } from '@/lib/academy/pairing-server';
import { allAcademyTraineeIds } from '@/lib/academy/book-server';
import { computeAcademyWeekAdherence } from '@/lib/academy/report';
import { buildCoachDashboard, HISTORY_WEEKS } from '@/lib/academy/coach-dashboard';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/academy/coach-dashboard[?scope=coach]
 *
 * Each trainee the caller may coach: completion this plan week and in each of the
 * four before it, plus a flag per prescribed quality session that was not run
 * (lib/academy/coach-dashboard.ts).
 *
 * Scoped like /api/academy/coach-today: `visibleTraineeIds` — an academy_coach sees
 * only their own trainees (the same pairing `requireTraineeAccess` reads); the
 * manager sees everyone, or their own with `?scope=coach`. Non-staff: 403.
 *
 * No laps are read (no `withExecution`): completion and quality need only the plan
 * and the runs. Five weeks are five calls, in parallel.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.isSuperUser && !caller.isStaff) {
      return NextResponse.json({ error: 'Staff access required', code: 'forbidden' }, { status: 403 });
    }
    const today = israelToday();
    const thisWeek = planWeekStartOf(today);
    const visible = await visibleTraineeIds(caller, request, { orThrow: true });
    const ids = visible === null ? await allAcademyTraineeIds(createServerClient()) : [...visible];
    if (!ids.length) {
      return NextResponse.json({ today, weekStart: thisWeek, trainees: [] }, { headers: { 'Cache-Control': 'private, no-store' } });
    }

    const starts = Array.from({ length: HISTORY_WEEKS + 1 }, (_, i) => addDaysToDateStr(thisWeek, -7 * i));
    const reports = await Promise.all(
      starts.map((weekStart) => computeAcademyWeekAdherence({ weekStart, onlyAthleteIds: ids, withQuality: true })),
    );
    const body = buildCoachDashboard({
      today,
      ids,
      weeks: reports.map((r) => ({ weekStart: r.weekStart, athletes: r.athletes })),
    });
    return NextResponse.json(body, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err: unknown) {
    console.error('GET /api/academy/coach-dashboard error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
