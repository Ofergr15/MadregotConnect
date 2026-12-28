import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { isUnder21 } from '@/lib/athletes/injury-right';
import { addressCarriesPowers } from '@/lib/auth/invite-token';
import { accountFirstOn, requestProven } from '@/lib/auth/one-account';
import { rowGivesMore } from '@/lib/auth/row-powers';
import { SIGN_IN_TABLE } from '@/lib/auth/sign-in-erase';
import { sessionIdOf } from '@/lib/auth/sign-in-record';
import { createSyntheticSession } from '@/lib/auth/synthetic-session';
import { COACH_ID } from '@/lib/constants';
import { rowsAtAddress } from '@/lib/db/exact-address';
import { placeholderNameFromEmail } from '@/lib/signup';
import { readJoiner } from './joiner';
import { plainAddress, standingOf } from './person';

/**
 * One account however a person comes in (`join_account_first`, off by default, for the whole club; only with `native_join_flow`).
 *
 * The account of somebody new is the row the approval opens later anyway: at their proven address, `invited`, not approved. It is
 * made when the mailed code was right, before the form. It opens no club content (lib/auth/approval-gate). There is one for an
 * address, and one is never made for, or found on, a row with rights, a member's row, a removed one or one of the academy.
 */

export interface WaitingAccount { id: string; email: string; name: string | null }
type Row = WaitingAccount & { approved: boolean | null; status: string | null; is_academy: boolean | null };

/** `other` = there is a row at this address, in these or other letters, that is not an account that waits. Throws when not read. */
async function lookAt(db: SupabaseClient, email: string): Promise<WaitingAccount | 'other' | null> {
  const { data, error } = await rowsAtAddress<Row>(db.from('athletes').select('id, email, name, approved, status, is_academy'), 'email', email);
  if (error) throw Object.assign(new Error('account not read'), { code: error.code });
  if (!data.length) return null;
  const [row] = data;
  const waits = data.length === 1 && row.email === email && row.approved === false && row.status === 'invited' && !row.is_academy;
  return waits ? { id: row.id, email: row.email, name: row.name } : 'other';
}

/** The account that waits at exactly this address, or null. */
export async function waitingAccountAt(db: SupabaseClient, email: string): Promise<WaitingAccount | null> {
  if (!plainAddress(email)) return null;
  const at = await lookAt(db, email);
  return at === 'other' ? null : at;
}

/** Only for an address that a code was just typed for. null = this address gets no account here, and the answer is as without it. */
async function accountFor(db: SupabaseClient, email: string): Promise<WaitingAccount | null> {
  if (!plainAddress(email) || await addressCarriesPowers(db, email)) return null;
  let at = await lookAt(db, email);
  if (!at) {
    const { data, error } = await db.from('athletes')
      .insert({ coach_id: COACH_ID, name: placeholderNameFromEmail(email), email, role: 'runner', status: 'invited', approved: false })
      .select('id, email, name').single();
    // Two phones at once: one row for an address (079), so the second one finds the first one's.
    if (error && error.code !== '23505') throw error;
    at = error ? await lookAt(db, email) : (data as WaitingAccount);
  }
  if (!at || at === 'other') return null;
  return await rowGivesMore(db, at.id, null) ? null : at;
}

export interface OpenedAccount { athleteId: string; email: string; session: unknown }

/** The account and its session. Throws when either could not be made: the code goes back, and the person tries again. */
export async function openAccount(db: SupabaseClient, email: string, headers: Headers): Promise<OpenedAccount | null> {
  const account = await accountFor(db, email);
  if (!account) return null;
  const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { autoRefreshToken: false, persistSession: false } });
  const made = await createSyntheticSession(admin, email, { athlete_id: account.id }, { way: 'join_code', headers, athleteId: account.id });
  if (made.error || !made.session) throw new Error('session not made');
  return { athleteId: account.id, email, session: made.session };
}

/**
 * When the address of this session was proven: the session began here with a mailed code, by its own recorded row. null = no such
 * row, another way in, or an ended one: then the person types a code again. `accessToken` = the one that was just let in with.
 */
export async function provenBySession(db: SupabaseClient, accessToken: string, athleteId: string): Promise<number | null> {
  const sessionId = sessionIdOf(accessToken);
  if (!sessionId) return null;
  const { data, error } = await db.from(SIGN_IN_TABLE).select('way, created_at').eq('session_id', sessionId).eq('athlete_id', athleteId).is('ended_at', null).maybeSingle();
  if (error) throw error;
  const row = data as { way: string; created_at: string } | null;
  const at = row?.way === 'join_code' ? Date.parse(row.created_at) : NaN;
  return Number.isFinite(at) ? at : null;
}

/** The account a request belongs to, when somebody is in it already: the same proven address. The approval opens it, with no link. */
export async function accountOfRequest(db: SupabaseClient, request: { id: string; email: string }): Promise<WaitingAccount | null> {
  if (!await accountFirstOn(db)) return null;
  const account = await waitingAccountAt(db, request.email);
  return account && await requestProven(db, request.id) ? account : null;
}

/**
 * May the person who waits at this address choose a password? Only with a form that was sent from the proven address and says they
 * are 21 or more: not known is no.
 */
export async function adultWaiting(db: SupabaseClient, email: string): Promise<boolean> {
  if (!plainAddress(email)) return false;
  const at = await standingOf(db, email).catch((err: Error) => { if (err.message === 'address written in two ways') return null; throw err; });
  const born = at?.is === 'waiting' ? readJoiner(at.row?.intake)?.birthDate : null;
  return !!born && !isUnder21({ birth_date: born });
}

/** A request that was declined: the password chosen while waiting goes with it. Never fails the decision, which is made by then. */
export async function forgetDeclinedPassword(db: SupabaseClient, email: string): Promise<void> {
  try {
    if (!await accountFirstOn(db)) return;
    const account = await waitingAccountAt(db, email);
    if (!account) return;
    const { error } = await db.from('member_passwords').delete().eq('athlete_id', account.id);
    if (error && !['42P01', 'PGRST205'].includes(error.code)) throw error;
  } catch (err) {
    console.error('[join] the password of a declined request was not erased', (err as { code?: string } | null)?.code ?? 'failed');
  }
}
