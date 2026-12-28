import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireCallerForAthlete } from '@/lib/auth/self-or-staff';
import { filterQualifyingRuns, type RunActivityRow } from '@/lib/prs/pr-buckets';
import { attachLapsForPrs } from '@/lib/prs/attach-laps';
import { readPrExclusions } from '@/lib/prs/exclusions-store';
import { readPrOverrides } from '@/lib/prs/overrides-store';
import { recordBests } from '@/lib/prs/record-bests';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { israelToday } from '@/lib/utils';
import { NEAR_PR_LIMIT, NEAR_PR_WINDOW_DAYS, NEAR_PR_WITHIN_SEC, nearPrs } from '@/lib/profile/near-prs';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// GET /api/athletes/[id]/near-prs — Profile v5, שיאים "מאמצים טובים": up to 3 efforts of the
// last 30 days within 60 s of the record (lib/profile/near-prs.ts). The record needs the full
// history, so it is read like /api/athletes/prs: paged, laps attached, exclusions and stated
// times applied (recordBests). Gate: the athlete themself, staff or a super user.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { denied } = await requireCallerForAthlete(request, id);
  if (denied) return denied;

  try {
    const supabase = createServerClient();
    const [acts, excluded, overrides] = await Promise.all([
      fetchAllRows<RunActivityRow>((from, to) =>
        supabase.from('athlete_activities')
          .select('id, activity_name, activity_type, start_time, distance, duration')
          .eq('athlete_id', id)
          .order('start_time', { ascending: false })
          .order('id')
          .range(from, to),
      ),
      readPrExclusions(supabase, id),
      readPrOverrides(supabase, id),
    ]);
    const runs = await attachLapsForPrs(supabase, id, filterQualifyingRuns(acts));
    const records = recordBests(runs, { excluded, overrides });
    return NextResponse.json({
      athleteId: id,
      windowDays: NEAR_PR_WINDOW_DAYS,
      withinSec: NEAR_PR_WITHIN_SEC,
      limit: NEAR_PR_LIMIT,
      efforts: nearPrs(runs, { today: israelToday(), records, excluded }),
    });
  } catch (err) {
    console.error('[near-prs] failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to load'), { status: 500 });
  }
}
