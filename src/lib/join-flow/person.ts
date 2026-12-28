import type { SupabaseClient } from '@supabase/supabase-js';
import { isSignInEligible } from '@/lib/auth/apple-signin';
import type { SignInMember } from '@/lib/auth/member-session';
import { escapeLike } from '@/lib/db/like';
import { isLikelyEmail } from '@/lib/signup';
import { addressProven } from './joiner';
import { signKey } from './tokens';

export interface RequestRow {
  id: string;
  email: string;
  status: string;
  full_name: string | null;
  phone: string | null;
  created_at: string;
  athlete_id: string | null;
  intake: unknown;
  status_secret_hash: string | null;
}
export const REQUEST_COLUMNS = 'id, email, status, full_name, phone, created_at, athlete_id, intake, status_secret_hash';

export type Standing =
  | { is: 'closed' }
  | { is: 'member'; member: SignInMember }
  /** `row` is null when they wait without a request of their own to show (a Strava sign-in). */
  | { is: 'waiting'; row: RequestRow | null }
  /** `hasRow`: an athletes row that nobody approved is at this address. The approval finds it; no Apple ID may go onto it. */
  | { is: 'declined'; hasRow?: true }
  /** `unproven`: somebody sent today's form with this address and never proved it. Never shown, only replaced. */
  | { is: 'new'; unproven: RequestRow | null; hasRow?: true };

/**
 * An address this flow takes. PostgREST reads `*` in a pattern as "anything", and no real address needs it,
 * a space, a comma or a bracket; `.local` and `@invalid` are made up by this server. Plain letters only: a phone in Hebrew
 * can add marks nobody sees.
 */
export const plainAddress = (email: string) => isLikelyEmail(email) && email.length <= 254 && /^[\x21-\x7e]+$/.test(email) && !/[\s,;<>"()*\\]|\.local$|@invalid$/.test(email);

/** `ilike` finds candidates whatever their case; only the same address counts. */
const sameAddress = (email: string) => (r: { email: string | null }) => (r.email ?? '').trim().toLowerCase() === email;

type Athlete = SignInMember & { approved: boolean | null };

/**
 * A row that was opened for them and never approved, with no request behind it: "you wait" would be about a request that
 * nobody has. Not in the academy, which decides on its own applicants. Only the address exactly as it is on the row, or the
 * approval would open a second one. A request that carries the row (a Strava sign-in, under an address this server made up)
 * is a request: waiting or declined, it is theirs.
 */
async function invitedRow(db: SupabaseClient, a: Athlete, email: string): Promise<'waiting' | 'declined' | 'no-request'> {
  if (a.status !== 'invited' || a.is_academy || a.email !== email) return 'waiting';
  const { data, error } = await db.from('signup_requests').select('status').eq('athlete_id', a.id).in('status', ['pending', 'rejected']).limit(20);
  if (error) throw error;
  if (!data?.length) return 'no-request';
  return (data as Array<{ status: string }>).some((r) => r.status === 'pending') ? 'waiting' : 'declined';
}

/**
 * Who an address is. Asked only for an address that was just proven. Every failed read throws:
 * "we could not look" must never read as "nobody".
 */
export async function standingOf(db: SupabaseClient, email: string): Promise<Standing> {
  if (!plainAddress(email)) throw new Error('not an address');
  const like = escapeLike(email);
  const [people, asked] = await Promise.all([
    db.from('athletes').select('id, email, name, group_id, status, approved, role, is_academy').ilike('email', like).limit(5),
    db.from('signup_requests').select(REQUEST_COLUMNS).ilike('email', like).in('status', ['pending', 'rejected']).order('created_at', { ascending: false }).limit(20),
  ]);
  if (people.error) throw people.error;
  if (asked.error) throw asked.error;
  const rows = ((people.data ?? []) as Athlete[]).filter(sameAddress(email));
  const athlete = rows.find((a) => a.email === email) ?? rows[0];
  let declinedBefore = false;
  if (athlete) {
    if (isSignInEligible(athlete)) {
      // The session is for the address exactly as it is on the row, as in today's email code.
      if (athlete.email !== email) throw new Error('address written in two ways');
      return { is: 'member', member: athlete };
    }
    if (athlete.approved === true) return { is: 'closed' };
    if (athlete.status === 'removed') return { is: 'declined' };
    const own = await invitedRow(db, athlete, email);
    if (own === 'waiting') return { is: 'waiting', row: null };
    declinedBefore = own === 'declined';
  }
  const hasRow = athlete ? { hasRow: true as const } : {};
  const requests = ((asked.data ?? []) as RequestRow[]).filter(sameAddress(email));
  const pending = requests.find((r) => r.status === 'pending');
  if (pending) {
    if (pending.athlete_id) return { is: 'waiting', row: null };
    return addressProven(pending.intake, pending.email) ? { is: 'waiting', row: pending } : { is: 'new', unproven: pending, ...hasRow };
  }
  return requests.length || declinedBefore ? { is: 'declined', ...hasRow } : { is: 'new', unproven: null, ...hasRow };
}

/** What the waiting screen shows. Never an age, a birth date or a parent's phone. */
export function waitingBody(row: RequestRow | null, email: string, provenAt: number) {
  return {
    ok: true,
    state: 'waiting' as const,
    key: row ? signKey(row.id, row.email, provenAt) : null,
    sentAt: row?.created_at ?? null,
    details: { email: row?.email ?? email, fullName: row?.full_name ?? null, phone: row?.phone ?? null },
  };
}

/** Does the club know this address: a person, or a request whose address was proven? */
export async function isKnown(db: SupabaseClient, email: string): Promise<boolean> {
  const like = escapeLike(email);
  const [people, asked] = await Promise.all([
    db.from('athletes').select('email').ilike('email', like).limit(5),
    db.from('signup_requests').select('email, intake').ilike('email', like).limit(20),
  ]);
  if (people.error) throw people.error;
  if (((people.data ?? []) as Array<{ email: string }>).some(sameAddress(email))) return true;
  if (asked.error) throw asked.error;
  return ((asked.data ?? []) as Array<{ email: string; intake: unknown }>).some((r) => sameAddress(email)(r) && addressProven(r.intake, r.email));
}
