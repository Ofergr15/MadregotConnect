import type { SupabaseClient } from '@supabase/supabase-js';
import { decrypt } from '@/lib/encryption';
import type { StravaTokens } from './client';

/** Throws when the credential cannot be opened. */
const isOwnLink = (stored: string, athleteId: string, stravaId: number | string) => {
  const auth = decrypt(stored) as StravaTokens;
  return auth.own_link_of === athleteId && String(auth.athlete_id) === String(stravaId);
};

/** A sign-in writes the credential anew: the mark to put in it, when the row has it for this same Strava. Never throws; unsure = no mark. */
export async function ownLinkToKeep(db: SupabaseClient, athleteId: string, stravaId: number): Promise<Pick<StravaTokens, 'own_link_of'>> {
  try {
    const { data, error } = await db.from('athletes').select('strava_auth').eq('id', athleteId).maybeSingle();
    const stored = (data as { strava_auth?: string | null } | null)?.strava_auth;
    return !error && stored && isOwnLink(stored, athleteId, stravaId) ? { own_link_of: athleteId } : {};
  } catch {
    return {};
  }
}

/**
 * Whoever's Strava is on a row signs in as that row. So when the row is given a staff right, the admin is told if
 * there is a Strava that we don't know the member connected from their own session: somebody else did, or it was
 * connected before `own_link_of` was kept. The mark names its row, so a credential that a merge moved to another row is not vouched for. Never throws; what cannot be read is said too. Nothing is changed here.
 */
export async function stravaToCheck(db: SupabaseClient, athleteId: string): Promise<boolean> {
  try {
    const { data, error } = await db.from('athletes').select('strava_athlete_id, strava_auth').eq('id', athleteId).maybeSingle();
    if (error) return true;
    const row = data as { strava_athlete_id?: number | string | null; strava_auth?: string | null } | null;
    if (!row || (!row.strava_athlete_id && !row.strava_auth)) return false;
    if (!row.strava_auth) return true;
    return !row.strava_athlete_id || !isOwnLink(row.strava_auth, athleteId, row.strava_athlete_id);
  } catch {
    return true;
  }
}
