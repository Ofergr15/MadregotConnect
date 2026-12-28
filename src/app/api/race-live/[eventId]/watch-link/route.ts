import { errorCode } from '@/lib/errors/swallowed';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { internalErrorBody } from '@/lib/api-error';
import { readRoster, setDecision, type LinkAction } from '@/lib/race-results/server';

export const dynamic = 'force-dynamic';

const ACTIONS: readonly LinkAction[] = ['attach', 'no_run', 'hide', 'clear'];

/**
 * PUT /api/race-live/{eventId}/watch-link — the staff's answer to a cross-check flag (S4e/g).
 * Staff only (403); 404 unless `race_results_v2` is on for the caller.
 *   { athleteId, action: 'attach', activityId } → this run is the runner's race (it must be the runner's own run)
 *   { athleteId, action: 'no_run' }             → the runner has no watch run for this race (clears the flag)
 *   { athleteId, action: 'hide' }               → a watch-only run is not shown at all
 *   { athleteId, action: 'clear' }              → back to the automatic match
 * Attaching an OFFICIAL result by hand is POST …/official-backfill with rows: [{ athleteId, chip }].
 * 503 `unavailable` until migration 404 (race_result_links) is applied.
 */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!caller.isStaff && !caller.isSuperUser) return NextResponse.json({ error: 'Staff access required', code: 'staff_required' }, { status: 403 });
  try {
    const db = createServerClient();
    if (!(await isFeatureEnabled('race_results_v2', caller.athleteId, db).catch(() => false))) {
      return NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });
    }
    const b = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const athleteId = typeof b.athleteId === 'string' ? b.athleteId : '';
    const action = ACTIONS.find((a) => a === b.action);
    const activityId = typeof b.activityId === 'string' && b.activityId ? b.activityId : null;
    if (!athleteId || !action || (action === 'attach' && !activityId)) {
      return NextResponse.json({ error: 'athleteId and action (attach + activityId | no_run | hide | clear) required', code: 'bad_request' }, { status: 400 });
    }
    const roster = await readRoster(db, eventId);
    if (!roster.some((e) => e.athleteId === athleteId)) return NextResponse.json({ error: 'runner not in this race', code: 'not_found' }, { status: 404 });
    if (action === 'attach') {
      const { data: run, error } = await db.from('athlete_activities').select('id, athlete_id').eq('id', activityId!).maybeSingle();
      if (error) throw new Error(`athlete_activities: ${error.message}`);
      if (!run || String((run as { athlete_id: string }).athlete_id) !== athleteId) {
        return NextResponse.json({ error: "not this runner's run", code: 'activity_mismatch' }, { status: 422 });
      }
    }
    const r = await setDecision(db, eventId, athleteId, action, activityId, caller.athleteId);
    if (r === 'unavailable') return NextResponse.json({ error: 'migration 404 not applied (race_result_links)', code: 'unavailable' }, { status: 503 });
    if (r === 'failed') return NextResponse.json(internalErrorBody('save failed'), { status: 500 });
    return NextResponse.json({ ok: true, athleteId, action, activityId: action === 'attach' ? activityId : null });
  } catch (error: unknown) {
    console.error('race watch link failed', eventId, errorCode(error));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
