import { NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { TRACK_RULE_COLS, trackFromFormOn } from '@/lib/academy/track-rule';
import { trackPacksOf, type TrackPackRow } from '@/lib/academy/track-packs';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { COACH_ID } from '@/lib/constants';
import { errorCode } from '@/lib/errors/swallowed';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/academy/track-packs → { teamsWithoutPack, onlineWithPack }, each [{ athleteId, name, byForm }].
 *
 * The academy manager only: whose track and pack don't match, among the trainees GET /api/academy/members already gives them.
 * Reads only; nobody is moved. Switch `academy_track_from_form`: off → 404. Not read → 503, never an empty list.
 */
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!isAcademyManager(caller)) return NextResponse.json({ error: 'Academy manager only', code: 'forbidden' }, { status: 403 });
  const db = createServerClient();
  if (!(await trackFromFormOn(db))) return NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });
  try {
    const rows = await fetchAllRows<TrackPackRow>((from, to) => db.from('athletes')
      .select(`id, name, group_id, status, approved, is_academy, academy_track, ${TRACK_RULE_COLS}`)
      .eq('coach_id', COACH_ID).eq('is_academy', true).order('id').range(from, to) as never);
    return NextResponse.json(trackPacksOf(rows));
  } catch (e) {
    console.error('[academy/track-packs] not read:', errorCode(e));
    return apiError(503, 'Could not read the list.');
  }
}
