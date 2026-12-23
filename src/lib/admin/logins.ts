import type { SupabaseClient } from '@supabase/supabase-js';
import { isProtectedEmail } from '@/lib/constants';
import { deleteAuthUsersByEmail, stravaLoginEmail } from '@/lib/admin/purge-athlete';

/** Escape LIKE wildcards so an address is matched literally (case-insensitively) by ilike. */
const likeLiteral = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export interface LoginOwner { id: string; email: string | null; strava_athlete_id?: number | null }

/**
 * The login addresses that belong to this athlete row and to nobody else. An address is left out when
 * another row still signs in with it:
 *  - another athletes row has it (whatever its status: a removed member can be brought back);
 *  - it is a `strava_<id>@…` address and another row holds that Strava id (after a merge the member's
 *    Strava sign-in keeps using the duplicate's address, see migration 097);
 *  - a legacy `coaches` row has it, unless that row goes too or is known to be this person (`coachRowGoes`);
 *  - it is a protected club address.
 * `also`: further addresses to consider (the session's own, on a self-delete).
 * A read that fails is an error, never "nobody uses it".
 */
export async function ownLogins(db: SupabaseClient, a: LoginOwner, opts: { coachRowGoes?: boolean; also?: Array<string | null> } = {}): Promise<{ emails: string[]; error?: string }> {
  const addresses = [...new Set([...(opts.also ?? []), a.email, stravaLoginEmail(a.strava_athlete_id)].filter((e): e is string => !!e).map((e) => e.trim().toLowerCase()))];
  const emails: string[] = [];
  try {
    for (const email of addresses) {
      if (isProtectedEmail(email)) continue;
      const same = await db.from('athletes').select('id').ilike('email', likeLiteral(email)).neq('id', a.id).limit(1);
      if (same.error) return { emails: [], error: `athletes: ${same.error.message}` };
      if (same.data?.length) continue;
      const stravaId = /^strava_(\d+)@strava\.madregot\.local$/.exec(email)?.[1];
      if (stravaId) {
        const linked = await db.from('athletes').select('id').eq('strava_athlete_id', Number(stravaId)).neq('id', a.id).limit(1);
        if (linked.error) return { emails: [], error: `athletes: ${linked.error.message}` };
        if (linked.data?.length) continue;
      }
      if (!opts.coachRowGoes) {
        const coach = await db.from('coaches').select('id').ilike('email', likeLiteral(email)).limit(1);
        if (coach.error) return { emails: [], error: `coaches: ${coach.error.message}` };
        if (coach.data?.length) continue;
      }
      emails.push(email);
    }
  } catch (err) {
    return { emails: [], error: (err as Error)?.message || 'failed' };
  }
  return { emails };
}

/**
 * For the routes that hard-delete an athlete row: remove its login FIRST, and stop the deletion when that
 * fails. This order can always be retried: while the row is there the admin can press delete again, and if
 * the row delete then fails, the member simply signs in again (the login is made anew on sign-in). The
 * other order would leave a live login that no screen can find any more. Returns an error string, or null.
 */
export async function removeOwnLogins(db: SupabaseClient, a: LoginOwner, opts: { coachRowGoes?: boolean } = {}): Promise<string | null> {
  const own = await ownLogins(db, a, opts);
  if (own.error) return own.error;
  if (own.emails.length === 0) return null;
  return (await deleteAuthUsersByEmail(db, own.emails)).error ?? null;
}
