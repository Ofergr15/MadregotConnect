import { NextResponse } from 'next/server';
import type { createServerClient } from '@/lib/supabase/server';
import { isAdminCaller } from '@/lib/auth/require-admin';
import { levelsFor, readGrants } from '@/lib/access/grants';
import { isAcademyManager } from './pairing-server';
import { audienceTrack, isTrackAudience } from './track-audience';
import { trackAudienceOn, trackMemberIds } from './track-audience-server';
import { errorCode } from '@/lib/errors/swallowed';

/** Why this caller may not send to this audience: only the academy's managers may pick a track, and only while the switch is on. */
export async function refuseTrackAudience(db: ReturnType<typeof createServerClient>, caller: Parameters<typeof isAcademyManager>[0] | null, type: unknown): Promise<Response | null> {
  if (!isTrackAudience(type)) return null;
  if (!caller || !isAcademyManager(caller)) return NextResponse.json({ error: 'Academy manager access required', code: 'track_audience_not_yours' }, { status: 403 });
  if (!(await trackAudienceOn(db))) return NextResponse.json({ error: 'Sending to one track is off', code: 'track_audience_off' }, { status: 409 });
  return null;
}

const no = (code: string, status: number, error: string) => NextResponse.json({ error, code }, { status });

/**
 * Why this person may not approve a kept survey to one track; null = go on (also for every other audience). They must be able to
 * send it themselves: an academy manager who only writes for approval would keep it once more, not publish it. The track's people
 * are read first: a failed read publishes nothing. 409 and not 503, because it surely did not go out.
 */
export async function refuseTrackApproval(db: ReturnType<typeof createServerClient>, user: Parameters<typeof isAcademyManager>[0] & { athleteId?: string | null }, type: unknown): Promise<Response | null> {
  if (!isTrackAudience(type)) return null;
  try {
    const refused = await refuseTrackAudience(db, user, type);
    if (refused) return refused;
    if (!isAdminCaller(user)) {
      const grant = user.athleteId ? (await readGrants(db, { orThrow: true }))[user.athleteId] : undefined;
      if (levelsFor({ role: 'runner' }, grant).surveys < 3) return no('track_audience_not_yours', 403, 'May not publish surveys');
    }
    await trackMemberIds(db, audienceTrack(type)!);
    return null;
  } catch (err) {
    console.error('[track-audience] not read, nothing is published:', errorCode(err));
    return no('track_audience_not_read', 409, 'The track was not read');
  }
}
