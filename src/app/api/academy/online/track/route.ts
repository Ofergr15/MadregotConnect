import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { err, onlineStaffGate } from '@/lib/academy/online-server';
import { ACADEMY_ONLINE_FEATURE, ACADEMY_TRACK_CHOICE_FEATURE, isUuid } from '@/lib/academy/online';
import { u21Among } from '@/lib/academy/u21';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { COACH_ID } from '@/lib/constants';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// PUT /api/academy/online/track { athleteId, track: 'online' | 'frontal' | null } → { athleteId, track }
//
// The academy manager says which academy a trainee is in: inside the packs ('frontal'), online, or "not chosen yet" (null, item 165).
// Writes athletes.academy_track (migration 411) and that a person chose it (academy_track_source = 'staff',
// migration 420; without the column the track is saved all the same). `athleteId` names the TRAINEE, never the
// caller. The coaches stay the same. Open with `academy_track_choice` or with `native_academy_online` (the online
// pane's own move button writes here too); both off → 404. The online trainee's home needs native_academy_online. Before 411 → 503 `unavailable`. Contract: docs/native-contracts/academy-online.md.
export async function PUT(request: Request) {
  const g = await onlineStaffGate(request, 'manager', [ACADEMY_TRACK_CHOICE_FEATURE, ACADEMY_ONLINE_FEATURE]);
  if (g.denied) return g.denied;
  const body = (await request.json().catch(() => null)) as { athleteId?: unknown; track?: unknown } | null;
  const athleteId = body?.athleteId;
  const track = body?.track;
  if (!isUuid(athleteId)) return err(400, 'bad_request', 'athleteId is required');
  // Clearing is said with an explicit null: a body without `track` is a mistake, not a wish.
  if (track !== 'online' && track !== 'frontal' && track !== null) return err(400, 'bad_request', "track must be 'online', 'frontal' or null");
  try {
    const { data: row, error: readErr } = await g.db.from('athletes').select('id, is_academy')
      .eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle<{ id: string; is_academy: boolean | null }>();
    if (readErr) throw readErr;
    if (!row) return err(404, 'not_found', 'No such athlete');
    if (!row.is_academy) return err(400, 'not_academy', 'Not an academy member');
    if ((await u21Among(g.db, [athleteId])).has(athleteId)) return err(400, 'u21_member', 'An under-21 member has no academy track');

    const write = (values: Record<string, unknown>) =>
      g.db.from('athletes').update(values).eq('id', athleteId).eq('coach_id', COACH_ID);
    // ONLINE is in no pack (lib/academy/injured-band): the pack goes, the coach stays.
    const pack = track === 'online' ? { academy_band_id: null } : {};
    let { error } = await write({ academy_track: track, academy_track_source: track ? 'staff' : null, ...pack });
    if (error && isMissingColumn(error, 'academy_track_source')) ({ error } = await write({ academy_track: track, ...pack }));
    if (error) {
      if (isMissingColumn(error)) return err(503, 'unavailable', 'The online academy is not set up yet');
      throw error;
    }
    return NextResponse.json({ athleteId, track });
  } catch (error) {
    console.error('[academy/online/track] PUT failed:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to set the track'), { status: 500 });
  }
}
