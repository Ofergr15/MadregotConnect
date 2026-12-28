import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireCallerForAthlete } from '@/lib/auth/self-or-staff';
import { filterQualifyingRuns, type RunActivityRow } from '@/lib/prs/pr-buckets';
import { attachLapsForPrs } from '@/lib/prs/attach-laps';
import { readPrExclusions } from '@/lib/prs/exclusions-store';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { israelToday } from '@/lib/utils';
import { prTrend } from '@/lib/profile/pr-trend';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// GET /api/athletes/[id]/pr-trend — Profile v5, שיאים "מגמה": per bucket (5k/10k/hm/fm),
// the best-to-date at the end of each month from January to this month (lib/profile/pr-trend.ts).
//
// The athlete themself, staff or a super user (requireCallerForAthlete) — the same gate as
// /api/athletes/prs, whose full run history this reads the same way (paged, laps attached).
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { denied } = await requireCallerForAthlete(request, id);
  if (denied) return denied;

  try {
    const supabase = createServerClient();
    const [acts, excluded] = await Promise.all([
      fetchAllRows<RunActivityRow>((from, to) =>
        supabase.from('athlete_activities')
          .select('id, activity_name, activity_type, start_time, distance, duration')
          .eq('athlete_id', id)
          .order('start_time', { ascending: true })
          .order('id')
          .range(from, to),
      ),
      readPrExclusions(supabase, id),
    ]);
    const runs = await attachLapsForPrs(supabase, id, filterQualifyingRuns(acts));
    return NextResponse.json({ athleteId: id, ...prTrend(runs, { today: israelToday(), excluded }) });
  } catch (err) {
    console.error('[pr-trend] failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to load'), { status: 500 });
  }
}
