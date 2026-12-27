import type { createServerClient } from '@/lib/supabase/server';
import { publicStatusFor } from '@/lib/onboarding/signup-status';

type Db = ReturnType<typeof createServerClient>;

/**
 * What became of the caller's own join request: for GET /api/auth/me, for somebody who is signed in
 * and not approved. Refusing a request leaves the account "pending", so without this they are
 * promised an approval for ever. The words are those of POST /api/public/signup/status.
 *
 * `me` is the row of the verified session, never anything the request asked for. A "no" is only read
 * from a request that belongs to this account by id: anybody can send the public form with this
 * address. A request that waits counts by the address too, because the form's request holds no
 * account id: both addresses are asked, the session's and the account's, which differ for a Strava
 * sign-in. Null = no request, or it could not be read: then nothing is said, never a "no".
 *
 * Null as well for somebody the academy is looking at. The academy form can leave the account as it
 * was (api/academy/register, leaveRowAlone), so an academy card that is not archived counts too,
 * by account or by address. An old "no" of the club is not the answer to that application.
 */
export async function ownRequestStatus(db: Db, me: { athleteId: string; emails: Array<string | null> }): Promise<'pending' | 'declined' | null> {
  try {
    const emails = [...new Set(me.emails.filter((e): e is string => !!e).map((e) => e.toLowerCase().trim()))];
    const card = () => db.from('academy_candidates').select('id').is('archived_at', null);
    const [own, open, cardById, cardByEmail] = await Promise.all([
      db.from('signup_requests').select('status').eq('athlete_id', me.athleteId).order('created_at', { ascending: false }).limit(20),
      db.from('signup_requests').select('id').in('email', emails).eq('status', 'pending').limit(1),
      card().eq('athlete_id', me.athleteId).limit(1),
      card().in('email', emails).limit(1),
    ]);
    const error = own.error || open.error || cardById.error || cardByEmail.error;
    if (error) {
      console.error('auth/me: own join request unreadable', error.code);
      return null;
    }
    if (cardById.data?.length || cardByEmail.data?.length) return null;
    const statuses = ((own.data ?? []) as Array<{ status: string }>).map((r) => r.status);
    if (open.data?.length || statuses.includes('pending')) return 'pending';
    return statuses.length && publicStatusFor(statuses[0]) === 'declined' ? 'declined' : null;
  } catch (err) {
    console.error('auth/me: own join request unreadable', (err as Error)?.name);
    return null;
  }
}
