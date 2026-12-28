import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireCallerForAthlete } from '@/lib/auth/self-or-staff';
import { COACH_ID } from '@/lib/constants';
import { mayCoach } from '@/lib/academy/pairing-server';
import { distanceForKind } from '@/lib/academy/goal';
import { loadGoal, loadThresholdPace } from '@/lib/academy/goal-server';
import { raceForecastFor } from '@/lib/profile/race-forecast';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// GET /api/athletes/[id]/race-forecast — Profile v5 (45.5), the race card's זמן צפוי and פער.
//
// The athlete themself, staff or a super user (requireCallerForAthlete). A member who is
// not in the academy always gets `available: false, reason: 'not_academy'` and nothing else
// is read: there is no forecast outside the academy (HANDOFF §5, §10.2; owner 19.12 11:30).
// An academy trainee's forecast is the academy's own estimate, held to the academy's own
// scope (`mayCoach`, as on /api/academy/goal): a coach sees their own trainees, not another
// coach's — so this route opens nothing the goal card does not already show.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { denied, caller } = await requireCallerForAthlete(request, id);
  if (denied) return denied;

  try {
    const supabase = createServerClient();
    const { data: athlete, error } = await supabase
      .from('athletes').select('id, is_academy').eq('id', id).eq('coach_id', COACH_ID).maybeSingle();
    if (error) throw error;
    if (!athlete) return NextResponse.json({ error: 'Athlete not found', code: 'not_found' }, { status: 404 });
    if (!(athlete as { is_academy?: boolean | null }).is_academy) {
      return NextResponse.json(raceForecastFor({ athleteId: id, isAcademy: false }));
    }
    if (!(await mayCoach(caller, id))) {
      return NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 });
    }
    const [read, thresholdSecPerKm] = await Promise.all([loadGoal(supabase, id), loadThresholdPace(supabase, id)]);
    const goal = read.goal;
    return NextResponse.json(raceForecastFor({
      athleteId: id,
      isAcademy: true,
      distanceKm: goal.distanceKm ?? distanceForKind(goal.goalType),
      goalSec: goal.goalTimeSec,
      thresholdSecPerKm,
    }));
  } catch (err) {
    console.error('[race-forecast] failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to load'), { status: 500 });
  }
}
