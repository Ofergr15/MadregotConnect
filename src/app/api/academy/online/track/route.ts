import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { err, onlineStaffGate } from '@/lib/academy/online-server';
import { isUuid, trackOf } from '@/lib/academy/online';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { COACH_ID } from '@/lib/constants';

export const dynamic = 'force-dynamic';

// PUT /api/academy/online/track { athleteId, track: 'online' | 'frontal' } → { athleteId, track }
//
// The academy manager moves a trainee between the frontal and the online academy (athletes.academy_track,
// migration 411). `athleteId` names the TRAINEE, never the caller. Same coaches either way — nothing else
// changes. Flag native_academy_online (off → 404); before 411 → 503 `unavailable`.
// Contract: docs/native-contracts/academy-online.md.
export async function PUT(request: Request) {
  const g = await onlineStaffGate(request, 'manager');
  if (g.denied) return g.denied;
  const body = (await request.json().catch(() => null)) as { athleteId?: unknown; track?: unknown } | null;
  const athleteId = body?.athleteId;
  const track = body?.track;
  if (!isUuid(athleteId)) return err(400, 'bad_request', 'athleteId is required');
  if (track !== 'online' && track !== 'frontal') return err(400, 'bad_request', "track must be 'online' or 'frontal'");
  try {
    const { data: row, error: readErr } = await g.db.from('athletes').select('id, is_academy')
      .eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle<{ id: string; is_academy: boolean | null }>();
    if (readErr) throw readErr;
    if (!row) return err(404, 'not_found', 'No such athlete');
    if (!row.is_academy) return err(400, 'not_academy', 'Not an academy member');
    const { error } = await g.db.from('athletes').update({ academy_track: track }).eq('id', athleteId).eq('coach_id', COACH_ID);
    if (error) {
      if (isMissingColumn(error)) return err(503, 'unavailable', 'The online academy is not available yet');
      throw error;
    }
    return NextResponse.json({ athleteId, track: trackOf(track) });
  } catch (error) {
    console.error('[academy/online/track] PUT failed:', error);
    return NextResponse.json(internalErrorBody('Failed to set the track'), { status: 500 });
  }
}
