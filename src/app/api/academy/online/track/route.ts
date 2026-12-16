import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { err, onlineStaffGate, readCohort, trackLayerOn } from '@/lib/academy/online-server';
import { isUuid, trackOf } from '@/lib/academy/online';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { COACH_ID } from '@/lib/constants';

export const dynamic = 'force-dynamic';

// PUT /api/academy/online/track { athleteId, track: 'online' | 'frontal', cohortId? } → { athleteId, track[, trackSource, cohortId] }
//
// The academy manager moves a trainee between the frontal and the online academy (athletes.academy_track,
// migration 411). `athleteId` names the TRAINEE, never the caller. Same coaches either way — nothing else
// changes. Flag native_academy_online (off → 404); before 411 → 503 `unavailable`.
// With academy_online_track on (item 14, migration 420): the choice is stamped `academy_track_source =
// 'staff'` so a later questionnaire never undoes it, and `cohortId` (a cohort uuid, or null = the season's
// Zoom) puts the trainee in an online cohort. A cohortId before 420 → 503; an unknown / archived one → 404.
// Contract: docs/native-contracts/academy-online.md (+ academy-online-track.md).
export async function PUT(request: Request) {
  const g = await onlineStaffGate(request, 'manager');
  if (g.denied) return g.denied;
  const body = (await request.json().catch(() => null)) as { athleteId?: unknown; track?: unknown; cohortId?: unknown } | null;
  const athleteId = body?.athleteId;
  const track = body?.track;
  if (!isUuid(athleteId)) return err(400, 'bad_request', 'athleteId is required');
  if (track !== 'online' && track !== 'frontal') return err(400, 'bad_request', "track must be 'online' or 'frontal'");
  try {
    const trackOn = await trackLayerOn(g.db, g.caller.athleteId);
    const sentCohort = trackOn && body?.cohortId !== undefined;
    const cohortId = sentCohort ? body?.cohortId : undefined;
    if (sentCohort && cohortId !== null && !isUuid(cohortId)) return err(400, 'bad_request', 'cohortId must be a uuid or null');
    const { data: row, error: readErr } = await g.db.from('athletes').select('id, is_academy')
      .eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle<{ id: string; is_academy: boolean | null }>();
    if (readErr) throw readErr;
    if (!row) return err(404, 'not_found', 'No such athlete');
    if (!row.is_academy) return err(400, 'not_academy', 'Not an academy member');
    if (typeof cohortId === 'string') {
      const c = await readCohort(g.db, cohortId).catch(() => null);
      if (!c) {
        // Before 420 readCohort answers null for every id: say "not yet", not "no such cohort".
        const probe = await g.db.from('academy_online_cohorts').select('id').limit(1);
        if (probe.error) return err(503, 'unavailable', 'Online cohorts are not available yet');
        return err(404, 'not_found', 'No such cohort');
      }
      if (c.archived_at) return err(404, 'not_found', 'No such cohort');
    }
    const update: Record<string, unknown> = { academy_track: track };
    if (trackOn) update.academy_track_source = 'staff';
    if (sentCohort) update.academy_online_cohort_id = cohortId;
    let { error } = await g.db.from('athletes').update(update).eq('id', athleteId).eq('coach_id', COACH_ID);
    if (error && isMissingColumn(error) && trackOn && !sentCohort) {
      // 411 without 420: the track still moves; there is no source column to stamp yet.
      ({ error } = await g.db.from('athletes').update({ academy_track: track }).eq('id', athleteId).eq('coach_id', COACH_ID));
    }
    if (error) {
      if (isMissingColumn(error)) return err(503, 'unavailable', 'The online academy is not available yet');
      throw error;
    }
    return NextResponse.json({
      athleteId, track: trackOf(track),
      ...(trackOn ? { trackSource: 'staff' as const } : {}),
      ...(sentCohort ? { cohortId } : {}),
    });
  } catch (error) {
    console.error('[academy/online/track] PUT failed:', error);
    return NextResponse.json(internalErrorBody('Failed to set the track'), { status: 500 });
  }
}
