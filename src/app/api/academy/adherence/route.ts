import { NextResponse } from 'next/server';
import { computeAcademyWeekAdherence } from '@/lib/academy/report';
import { reportSayingNoPlan } from '@/lib/academy/no-plan-said';
import { createServerClient } from '@/lib/supabase/server';
import { requireCallerForAthlete } from '@/lib/auth/self-or-staff';
import { mayCoach, visibleTraineeIds } from '@/lib/academy/pairing-server';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/academy/adherence?weekStart=YYYY-MM-DD&athleteId=xxx
 * Per-academy-athlete compliance for a week: planned vs actual (distance/duration/pace).
 * `academy_no_plan_said`: the club's week is not shown as the plan of a trainee with no club group and no week of their own.
 */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    // No athleteId means the whole academy's compliance table — staff only.
    // With one, an athlete may pull their own.
    const athleteId = searchParams.get('athleteId');
    const { denied, caller } = await requireCallerForAthlete(request, athleteId);
    if (denied) return denied;
    // One coach's trainees are not another coach's: the whole table is the
    // manager's, a coach gets their own rows, and one athlete needs to be theirs.
    if (athleteId && !(await mayCoach(caller, athleteId))) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }
    const visible = athleteId ? null : await visibleTraineeIds(caller, request, { orThrow: true });

    const report = await computeAcademyWeekAdherence({
      weekStart: searchParams.get('weekStart'),
      onlyAthleteId: searchParams.get('athleteId'),
      // The compliance table leads with accuracy, so it needs the verdicts. Only
      // the compact summary crosses the wire — laps stay on this side.
      withExecution: true,
      showSecond: true,
    });
    const shown = visible ? { ...report, athletes: report.athletes.filter(a => visible.has(a.athleteId)) } : report;
    return NextResponse.json(await reportSayingNoPlan(createServerClient, shown, caller.athleteId));
  } catch (error: any) {
    console.error('Academy adherence error:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to compute adherence'), { status: 500 });
  }
}
