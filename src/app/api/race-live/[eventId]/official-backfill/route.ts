import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { internalErrorBody } from '@/lib/api-error';
import { countPlan, parseBackfillBody, planBackfill } from '@/lib/race-results/backfill';
import { applyBackfill, fetchProviderRows, loadRaceResultsV2 } from '@/lib/race-results/server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * POST /api/race-live/{eventId}/official-backfill — the staff's official results after the race (S4b).
 * Staff only (403 otherwise); 404 unless `race_results_v2` is on for the caller. Never run by any job.
 *   { dryRun: true,  text: "<pasted results / CSV>" }  → the plan, row by row: change / unchanged / rejected + why
 *   { dryRun: true,  rows: [{ bib?, name?, athleteId?, chip?, gun? }] } → the same for typed rows
 *   { dryRun: true,  source: "provider" } → Valencia marathon only: asks the organizer's search once per roster
 *                                          bib (the race-day job's rules) and previews what it found, nothing written
 *   { dryRun: false, text | rows, publish?: true } → writes the plan's `change` rows as the official finish
 *                                          (race_splits, source 'manual'); `publish` also writes the champions table
 * The apply re-plans from the body on the server: a preview is advice, the stored state decides.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!caller.isStaff && !caller.isSuperUser) return NextResponse.json({ error: 'Staff access required', code: 'staff_required' }, { status: 403 });
  try {
    const db = createServerClient();
    if (!(await isFeatureEnabled('race_results_v2', caller.athleteId, db).catch(() => false))) {
      return NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });
    }
    const body = parseBackfillBody(await request.json().catch(() => null));
    if ('error' in body) return NextResponse.json(body, { status: body.code === 'payload_too_large' ? 413 : 400 });
    const loaded = await loadRaceResultsV2(db, eventId);
    if (!loaded) return NextResponse.json({ error: 'event not found', code: 'not_found' }, { status: 404 });

    let rows = body.rows;
    let provider = null;
    if (body.source === 'provider') {
      provider = await fetchProviderRows(loaded.event, loaded.roster);
      if (!provider) return NextResponse.json({ error: 'no results provider for this race', code: 'no_provider' }, { status: 422 });
      rows = provider.rows;
    }
    const plan = planBackfill(rows, loaded.roster, loaded.official, loaded.frame?.courseM ?? null);
    const counts = countPlan(plan);
    if (body.dryRun) {
      return NextResponse.json({
        dryRun: true, counts, plan,
        ...(provider ? { provider: { asked: provider.asked, unreached: provider.unreached, refused: provider.refused, skipped: provider.skipped }, rowsForApply: rows } : {}),
      });
    }
    const outcome = await applyBackfill(db, eventId, plan, { by: caller.athleteId, publish: body.publish });
    return NextResponse.json({ dryRun: false, counts, plan, ...outcome });
  } catch (error: unknown) {
    console.error('race official backfill failed', eventId, errorCode(error));
    return NextResponse.json(internalErrorBody('backfill failed'), { status: 500 });
  }
}
