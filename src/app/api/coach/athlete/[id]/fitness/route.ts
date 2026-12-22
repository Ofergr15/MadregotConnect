import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { staffAthleteScope } from '@/lib/academy/staff-scope';
import { isFeatureEnabled } from '@/lib/features/server';
import { loadAthleteFeeds } from '@/lib/academy/data-feed-server';
import { shiftDate } from '@/lib/academy/load';
import { BACKFILL_DAYS, clubRunnerLoads } from '@/lib/academy/load-server';
import { buildLoadPayload } from '@/lib/academy/load-payload';
import { laneThresholdFor, shapeRunnerFitness } from '@/lib/coach/runner-fitness';
import { COACH_ID } from '@/lib/constants';
import { israelToday } from '@/lib/utils';
import { internalErrorBody } from '@/lib/api-error';
import { reportRouteError } from '@/lib/sentry/report-route-error';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const RANGES = ['6w', '3m'] as const;
type Range = (typeof RANGES)[number];

// GET /api/coach/athlete/[id]/fitness?range=6w|3m
//
// TP-VS-MADREGOT §2 rank 7: fitness, fatigue and form (CTL / ATL / TSB) for a club runner,
// for the staff runner card. The academy engine (pmc.ts + load-server.ts), with the pack
// lane reference as the threshold until the runner has a test (lib/coach/runner-fitness).
//
// Staff only (requireStaffCaller, the verified-session staff gate), and only a runner in the
// caller's staff scope (`staffAthleteScope`: club staff any runner, an academy manager the
// academy, an academy coach their own trainees); anyone else gets the same 404 as an
// unknown id. Read-only: no load row is written. The runner's own routes are unchanged.
// Behind `coach_runner_fitness` (off by default), resolved for the CALLER: off = 404.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (!(await isFeatureEnabled('coach_runner_fitness', caller.athleteId).catch(() => false))) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  const { id } = await params;
  if (!/^[0-9a-zA-Z-]{1,64}$/.test(id)) return NextResponse.json({ error: 'bad id' }, { status: 400 });
  const range = (new URL(request.url).searchParams.get('range') || '3m') as Range;
  if (!RANGES.includes(range)) return NextResponse.json({ error: 'range must be 6w or 3m' }, { status: 400 });
  try {
    const db = createServerClient();
    const scope = await staffAthleteScope(db, caller);
    if (scope && !scope.has(id)) return NextResponse.json({ error: 'Athlete not found' }, { status: 404 });

    const { data: athlete } = await db.from('athletes').select('id, coach_id, group_id').eq('id', id).maybeSingle();
    if (!athlete || athlete.coach_id !== COACH_ID) return NextResponse.json({ error: 'Athlete not found' }, { status: 404 });
    let groupName: string | null = null;
    if (athlete.group_id) {
      const { data: g } = await db.from('groups').select('name').eq('id', athlete.group_id).maybeSingle();
      groupName = (g?.name as string | null) ?? null;
    }
    const lane = laneThresholdFor(groupName);

    const today = israelToday();
    const [loads, feeds] = await Promise.all([
      clubRunnerLoads(db, id, { since: shiftDate(today, -BACKFILL_DAYS), today, laneThresholdSec: lane?.thresholdSec ?? null }),
      loadAthleteFeeds(db, id),
    ]);
    const payload = buildLoadPayload({
      rows: loads.rows, tests: loads.tests, today, range, gate: { feed: feeds.run, pending: loads.pending },
    });
    return NextResponse.json(shapeRunnerFitness(id, payload, loads.basis, lane), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('[coach/athlete/fitness] failed:', error);
    reportRouteError('coach/athlete/fitness', error);
    return NextResponse.json(internalErrorBody('Failed to load fitness'), { status: 500 });
  }
}
