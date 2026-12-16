import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { err } from '@/lib/academy/online-server';
import { cohortGate } from '@/lib/academy/online-cohorts-server';
import { isUuid } from '@/lib/academy/online';
import {
  ACADEMY_ONLINE_COHORTS_TABLE, COHORT_COLS, cohortOut, cohortRowPatch, linkNeedsDate, validCohortInput, type CohortRow,
} from '@/lib/academy/online-track';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import type { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

// PATCH  /api/academy/online/cohorts/:id { name?, zoomLink?, firstDate?, time?, everyDays? } → { cohort }
// DELETE /api/academy/online/cohorts/:id → 204   archives it: its trainees fall back to the season's Zoom
//
// Staff only; flags native_academy_online + academy_online_track (off → 404). Before 420 → 503.
// Contract: docs/native-contracts/academy-online-track.md.

type Ctx = { params: Promise<{ id: string }> };
const unavailable = () => err(503, 'unavailable', 'Online cohorts are not available yet');

async function load(db: ReturnType<typeof createServerClient>, id: string): Promise<CohortRow | null | 'unavailable'> {
  const { data, error } = await db.from(ACADEMY_ONLINE_COHORTS_TABLE).select(COHORT_COLS).eq('id', id).maybeSingle();
  if (error) {
    if (isMissingTable(error)) return 'unavailable';
    throw error;
  }
  return (data as CohortRow | null) ?? null;
}

export async function PATCH(request: Request, ctx: Ctx) {
  const g = await cohortGate(request);
  if (g.denied) return g.denied;
  const { id } = await ctx.params;
  if (!isUuid(id)) return err(404, 'not_found', 'Not found');
  const v = validCohortInput(await request.json().catch(() => null), true);
  if (!v.ok) return NextResponse.json({ error: 'Invalid cohort', code: 'bad_request', fields: v.fields }, { status: 400 });
  try {
    const cur = await load(g.db, id);
    if (cur === 'unavailable') return unavailable();
    if (!cur || cur.archived_at) return err(404, 'not_found', 'Not found');
    const patch = cohortRowPatch(v.value);
    if (linkNeedsDate({ ...cur, ...patch })) return NextResponse.json({ error: 'A Zoom link needs a first date', code: 'bad_request', fields: ['firstDate'] }, { status: 400 });
    const { data, error } = await g.db.from(ACADEMY_ONLINE_COHORTS_TABLE)
      .update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id).select(COHORT_COLS).single<CohortRow>();
    if (error) throw error;
    return NextResponse.json({ cohort: cohortOut(data) });
  } catch (error) {
    console.error('[academy/online/cohorts/:id] PATCH failed:', error);
    return NextResponse.json(internalErrorBody('Failed to update the cohort'), { status: 500 });
  }
}

export async function DELETE(request: Request, ctx: Ctx) {
  const g = await cohortGate(request);
  if (g.denied) return g.denied;
  const { id } = await ctx.params;
  if (!isUuid(id)) return err(404, 'not_found', 'Not found');
  try {
    const cur = await load(g.db, id);
    if (cur === 'unavailable') return unavailable();
    if (!cur || cur.archived_at) return err(404, 'not_found', 'Not found');
    const now = new Date().toISOString();
    const { error } = await g.db.from(ACADEMY_ONLINE_COHORTS_TABLE).update({ archived_at: now, updated_at: now }).eq('id', id);
    if (error) throw error;
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    console.error('[academy/online/cohorts/:id] DELETE failed:', error);
    return NextResponse.json(internalErrorBody('Failed to archive the cohort'), { status: 500 });
  }
}
