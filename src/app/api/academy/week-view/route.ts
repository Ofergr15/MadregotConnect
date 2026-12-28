import { NextResponse } from 'next/server';
import { computeAcademyWeekAdherence } from '@/lib/academy/report';
import { requireSelfOrTraineeAccess } from '@/lib/academy/pairing-server';
import { toTraineeWeekView } from '@/lib/academy/week-view';
import { israelToday } from '@/lib/utils';
import { internalErrorBody } from '@/lib/api-error';
import { isCalendarDate } from '@/lib/calendar-date';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/academy/week-view?athleteId=…[&weekStart=YYYY-MM-DD]
 *
 * One trainee's plan week (Sunday-anchored) as seven days: each day's planned
 * sessions with the four engines' answers and a watch-first `headline`, plus the
 * runs no session claimed (lib/academy/week-view.ts). The per-session shape is
 * /api/academy/week-vs-plan's, unchanged.
 *
 * Self, or one of the trainee's coaches / the academy manager
 * (`requireSelfOrTraineeAccess`) — any other coach is refused, as in #204.
 */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const athleteId = searchParams.get('athleteId');
    if (!athleteId) return NextResponse.json({ error: 'athleteId required', code: 'bad_request' }, { status: 400 });
    const weekStartParam = searchParams.get('weekStart');
    if (weekStartParam && !isCalendarDate(weekStartParam)) {
      return NextResponse.json({ error: 'weekStart must be YYYY-MM-DD', code: 'bad_request' }, { status: 400 });
    }
    const { denied } = await requireSelfOrTraineeAccess(request, athleteId);
    if (denied) return denied;

    const report = await computeAcademyWeekAdherence({
      weekStart: weekStartParam,
      onlyAthleteId: athleteId,
      keepDetail: true, // server-side only; the view drops it
      showSecond: true,
    });
    const mine = report.athletes.find((a) => a.athleteId === athleteId);
    const body = toTraineeWeekView(
      athleteId,
      report.weekStart,
      mine ? mine.week : { plannedCount: 0, completedCount: 0, workouts: [] },
      israelToday(),
    );
    return NextResponse.json(body, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err: unknown) {
    console.error('GET /api/academy/week-view error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
