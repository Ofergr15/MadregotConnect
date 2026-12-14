import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { err } from '@/lib/academy/online-server';
import { cohortGate } from '@/lib/academy/online-cohorts-server';
import {
  ACADEMY_ONLINE_COHORTS_TABLE, COHORT_COLS, cohortOut, cohortRowPatch, linkNeedsDate, nextMeetings, validCohortInput,
  type CohortRow,
} from '@/lib/academy/online-track';
import { isMissingTable } from '@/lib/supabase/schema-drift';

export const dynamic = 'force-dynamic';

// GET  /api/academy/online/cohorts[?archived=1] → { cohorts: [Cohort & { meetings }] }
// POST /api/academy/online/cohorts { name, zoomLink?, firstDate?, time?, everyDays? } → 201 { cohort }
//
// Item 14: online cohorts — each its own Zoom link and biweekly meeting (first date + every N days, HH:MM
// Asia/Jerusalem). Staff only (any staff member, the academy manager, super user); flags native_academy_online
// + academy_online_track (off → 404). Before migration 420 → 503 `unavailable`.
// Contract: docs/native-contracts/academy-online-track.md.

const unavailable = () => err(503, 'unavailable', 'Online cohorts are not available yet');

export async function GET(request: Request) {
  const g = await cohortGate(request);
  if (g.denied) return g.denied;
  const withArchived = new URL(request.url).searchParams.get('archived') === '1';
  try {
    let q = g.db.from(ACADEMY_ONLINE_COHORTS_TABLE).select(COHORT_COLS);
    if (!withArchived) q = q.is('archived_at', null);
    const { data, error } = await q.order('created_at', { ascending: true });
    if (error) {
      if (isMissingTable(error)) return unavailable();
      throw error;
    }
    const now = Date.now();
    const cohorts = ((data || []) as CohortRow[]).map(cohortOut).map((c) => ({
      ...c, meetings: c.zoomLink && !c.archived ? nextMeetings({ firstDate: c.firstDate, time: c.time, everyDays: c.everyDays }, now) : [],
    }));
    return NextResponse.json({ cohorts });
  } catch (error) {
    console.error('[academy/online/cohorts] GET failed:', error);
    return NextResponse.json(internalErrorBody('Failed to load cohorts'), { status: 500 });
  }
}

export async function POST(request: Request) {
  const g = await cohortGate(request);
  if (g.denied) return g.denied;
  const v = validCohortInput(await request.json().catch(() => null), false);
  if (!v.ok) return NextResponse.json({ error: 'Invalid cohort', code: 'bad_request', fields: v.fields }, { status: 400 });
  const row: Record<string, unknown> = { every_days: 14, ...cohortRowPatch(v.value), created_by: g.caller.athleteId };
  if (linkNeedsDate(row)) return NextResponse.json({ error: 'A Zoom link needs a first date', code: 'bad_request', fields: ['firstDate'] }, { status: 400 });
  try {
    const { data, error } = await g.db.from(ACADEMY_ONLINE_COHORTS_TABLE).insert(row).select(COHORT_COLS).single<CohortRow>();
    if (error) {
      if (isMissingTable(error)) return unavailable();
      throw error;
    }
    return NextResponse.json({ cohort: cohortOut(data) }, { status: 201 });
  } catch (error) {
    console.error('[academy/online/cohorts] POST failed:', error);
    return NextResponse.json(internalErrorBody('Failed to add the cohort'), { status: 500 });
  }
}
