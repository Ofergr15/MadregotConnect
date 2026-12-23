import { hasDeletedAddress } from '@/lib/account/deleted-proof';
import { invalidateRoster } from '@/lib/coach/roster-cache';
import { stravaLoginEmail } from '@/lib/admin/purge-athlete';

/**
 * Free a Strava account from the row of a DELETED member, so its owner can use it again.
 *
 * `athletes.strava_athlete_id` is unique and deletions used to keep it, so somebody who deleted their
 * account and came back could not link Strava to the new one, and "sign in with Strava" opened the dead row.
 *
 * Call it only after Strava itself has said who is signing in (the code exchange): `stravaId` is that
 * answer, never something from a request. The row must then be ALL of:
 *   1. holding exactly this Strava id;
 *   2. addressed `deleted+<its own id>@invalid`. Only `anonymise_athlete` writes that, so the account WAS
 *      deleted. Somebody staff merely removed keeps their own address and never matches;
 *   3. status `removed`. An active, invited or paused row is somebody in the club, whatever its address;
 *   4. without a Garmin credential (one means the row is in use).
 * Two parts of `isProvenDeleted` are left out on purpose, the name and the Strava token: they are exactly
 * what an earlier sign-in by the returning person wrote on the row, and (1) already ties them to its owner.
 *
 * All four are in the UPDATE itself, so a row that changes in between is not touched. It gives nobody
 * access: the row stays removed, and the caller goes on to the ordinary link or the ordinary new sign-up,
 * which waits for approval. What that sign-in wrote (name, picture, token) goes too, so the row is a
 * proven deletion again.
 *
 * `none`: no such row, carry on exactly as before. `error`: not known, so do not go on to use the row.
 */
export type ReleaseResult = 'released' | 'none' | 'error';

/** Gender-neutral, and still ends the way `isProvenDeleted` expects. */
const DEAD_ROW_NAME = 'חברות לשעבר';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (table: string) => any };

export async function releaseStravaFromDeleted(db: Db, stravaId: number): Promise<ReleaseResult> {
  try {
    const { data, error } = await db.from('athletes').select('id, email, status').eq('strava_athlete_id', stravaId).limit(5);
    if (error) return 'error';
    const dead = ((data ?? []) as Array<{ id: string; email: string | null; status: string | null }>)
      .find((r) => hasDeletedAddress(r) && r.status === 'removed');
    if (!dead) return 'none';
    const freed = await db.from('athletes')
      .update({ strava_athlete_id: null, strava_auth: null, strava_enabled: false, name: DEAD_ROW_NAME, avatar_url: null })
      .eq('id', dead.id).eq('email', dead.email).eq('status', 'removed').eq('strava_athlete_id', stravaId).is('garmin_auth', null)
      .select('id');
    invalidateRoster();
    if (freed.error) return 'error';
    if (!(freed.data ?? []).length) return 'none';
    console.info('[strava] freed a Strava account from a deleted member row', { athleteId: dead.id });
    return 'released';
  } catch {
    return 'error';
  }
}

/**
 * Free a Strava account from a member's own REMOVED duplicate, so the row they use can hold it.
 *
 * The proof that both rows are one person has two halves, and the caller brings the first: the member
 * started this link themselves, signed in as `livingId`, and Strava's own answer was `stravaId`. The
 * second is the duplicate's address, `strava_<stravaId>@…`: that row has no other identity than this
 * Strava account, so whoever holds the account is that row's person. A removed row with an address of
 * its own is never freed here: one Strava account on two real addresses is for staff to look at.
 *
 * `livingId` must be an approved, active member: a new account waiting for approval gets nothing.
 *
 * Only the id goes. The row stays removed with its history, and restoring it still works: the address
 * carries the same Strava id, and that is how a Strava sign-in finds it.
 */
export async function releaseStravaFromDuplicate(db: Db, stravaId: number, livingId: string): Promise<ReleaseResult> {
  try {
    const living = await db.from('athletes').select('id, email, status, approved').eq('id', livingId).maybeSingle();
    if (living.error) return 'error';
    if (living.data?.status !== 'active' || living.data.approved !== true || hasDeletedAddress(living.data)) return 'none';
    const freed = await db.from('athletes').update({ strava_athlete_id: null, strava_auth: null })
      .eq('strava_athlete_id', stravaId).eq('email', stravaLoginEmail(stravaId)).eq('status', 'removed').neq('id', livingId)
      .select('id');
    if (freed.error) return 'error';
    if (!(freed.data ?? []).length) return 'none';
    console.info('[strava] freed a Strava account from a removed duplicate', { athleteId: freed.data[0].id, livingId });
    return 'released';
  } catch {
    return 'error';
  }
}
