/**
 * Is this athletes row a DELETED person? The address alone does not say so.
 *
 * `anonymise_athlete` (193) gives the row `deleted+<id>@invalid`, but keeps `strava_athlete_id`: if the
 * person signs in with Strava again, that row is adopted (name and Strava token written, address not
 * touched), and it could be made active again. So the address counts only together with everything
 * else a deletion leaves. Anything missing, or a column that was not read, is "not proven".
 */
export const DELETED_PROOF_COLUMNS = 'id, email, name, status, has_strava, has_garmin';

export interface DeletedProofRow {
  id: string;
  email?: string | null;
  name?: string | null;
  status?: string | null;
  has_strava?: boolean | null;
  has_garmin?: boolean | null;
}

/** The address 193 writes for exactly this row. */
export function hasDeletedAddress(r: Pick<DeletedProofRow, 'id' | 'email'>): boolean {
  return !!r.id && r.email === `deleted+${r.id}@invalid`;
}

export function isProvenDeleted(r: DeletedProofRow): boolean {
  return hasDeletedAddress(r)
    && r.status === 'removed'
    && (r.name ?? '').trim().endsWith('לשעבר') // the name 193 writes; a Strava sign-in replaces it
    && r.has_strava === false
    && r.has_garmin === false;
}
