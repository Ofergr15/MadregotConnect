import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { isFeatureEnabled } from '@/lib/features/server';
import { MEMBERS_TRACK_FEATURE, tracksById, type TrackRow } from './members-track';
import type { AcademyTrack } from './online';

/**
 * The track of `memberIds` (the caller's own scope, decided by the members route), or null while
 * `academy_members_track` is off for the caller, or on any error resolving it. Its own read, not a column tier of
 * the route's athletes select: before migration 411 it fails alone and the field is simply not sent.
 */
export async function readMembersTrack(
  supabase: ReturnType<typeof createServerClient>,
  callerId: string | null,
  memberIds: string[],
): Promise<Map<string, AcademyTrack> | null> {
  if (!callerId) return null;
  try {
    if (!(await isFeatureEnabled(MEMBERS_TRACK_FEATURE, callerId, supabase))) return null;
    const { data, error } = await supabase.from('athletes').select('id, academy_track')
      .eq('coach_id', COACH_ID).in('id', memberIds);
    return error || !Array.isArray(data) ? null : tracksById(data as TrackRow[]);
  } catch {
    return null;
  }
}
