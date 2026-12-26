import type { SupabaseClient } from '@supabase/supabase-js';
import { forgetEmailAdded, noteEmailAdded } from '@/lib/account/email-added';
import { isUnder21 } from '@/lib/athletes/injury-right';
import { stravaIdFromAuthEmail } from '@/lib/auth/athlete-identity';
import { CODE_TTL_MS, MAX_SENDS, SEND_WINDOW_MS, hashCode, newCode } from '@/lib/auth/email-code';
import { addressCarriesPowers } from '@/lib/auth/invite-token';
import { rowGivesMore } from '@/lib/auth/row-powers';
import type { SessionUser } from '@/lib/auth-session';
import { rowsAtAddress } from '@/lib/db/exact-address';
import { notifyLoginCode } from '@/lib/email';
import { checkCode, spendCodes } from '@/lib/join-flow/codes';
import { keyed } from '@/lib/join-flow/limits';
import { isMissingColumn } from '@/lib/supabase/schema-drift';

/**
 * A member who came in with Strava has no address of their own, only the one this server made up. Here they give a real one:
 * a code goes to it, and only the right code saves it on their row (`member_set_email`, /api/me/email).
 *
 * Only for that case. Whoever has a real address keeps it: their session and their codes find them by it. And only while the
 * Strava account is on the row, because that is what keeps the present sign-in working once the made-up address is gone.
 *
 * The codes are the sign-in's (table `login_codes`, same length, life, tries and sends), under a key of their own: this member
 * and this address, hashed. So a code from here opens no sign-in, a sign-in code saves nothing here, and neither uses up the
 * other's tries. No address is stored before it is proven.
 */
export const SENDS_A_DAY = 10;
/** Codes from here to one address, over all members. */
export const ADDRESS_A_DAY = 5;
const DAY_MS = 24 * 3_600_000;

export type SetEmailState = 'can_set' | 'has_address' | 'staff' | 'needs_strava' | 'not_available';
export interface Standing { state: SetEmailState; email: string | null; madeUp: string; stravaId: number | null; role: string | null }

type Row = { id: string; email: string | null; strava_athlete_id: number | string | null; role: string | null; birth_date: string | null; is_youth?: boolean | null };

const mine = (athleteId: string) => `set-email:${athleteId}:`;
const about = (email: string) => keyed('set-email-v1', email);
const keyOf = (athleteId: string, email: string) => `${mine(athleteId)}${about(email)}`;
const since = (ms: number) => new Date(Date.now() - ms).toISOString();

/** Throws when anything could not be read: "could not check" is never "may". */
export async function setEmailStanding(db: SupabaseClient, user: SessionUser & { athleteId: string }): Promise<Standing> {
  const read = (more: string) => db.from('athletes').select(`id, email, strava_athlete_id, role, birth_date${more}`).eq('id', user.athleteId).maybeSingle();
  let { data, error } = await read(', is_youth');
  if (error && isMissingColumn(error, 'is_youth')) ({ data, error } = await read(''));   // before migration 414: no such mark
  if (error) throw error;
  if (!data) throw new Error('member not read');
  const row = data as unknown as Row;
  const madeUp = row.email ?? '';
  const own = stravaIdFromAuthEmail(madeUp);
  const at = (state: SetEmailState, email: string | null = null): Standing => ({ state, email, madeUp, stravaId: own, role: row.role ?? null });
  if (!own) return at('has_address', madeUp || null);
  if (user.isStaff || user.isSuperUser || user.canApprove || await rowGivesMore(db, user.athleteId, null)) return at('staff');
  // The session must find this row by the Strava account alone.
  if (Number(row.strava_athlete_id) !== own || stravaIdFromAuthEmail(user.email) !== own) return at('needs_strava');
  if (isUnder21(row)) return at('not_available');
  return at('can_set');
}

async function counted(query: PromiseLike<{ count: number | null; error: unknown }>): Promise<number> {
  const { count, error } = await query;
  if (error || typeof count !== 'number') throw error ?? new Error('not counted');
  return count;
}
const codes = (db: SupabaseClient) => db.from('login_codes').select('id', { count: 'exact', head: true });

/**
 * Makes the code. The limit that is said out loud counts this member's own requests and nothing about the address.
 * The row is written first and counted with itself, so many at once cannot all pass.
 */
export async function makeCode(db: SupabaseClient, athleteId: string, email: string): Promise<{ code: string } | 'too-many'> {
  const own = `${mine(athleteId)}%`;
  const over = async (more: number) => {
    const [quarter, day] = await Promise.all([
      counted(codes(db).like('email', own).gte('created_at', since(SEND_WINDOW_MS))),
      counted(codes(db).like('email', own).gte('created_at', since(DAY_MS))),
    ]);
    return quarter + more > MAX_SENDS || day + more > SENDS_A_DAY;
  };
  if (await over(1)) return 'too-many';
  const key = keyOf(athleteId, email);
  const code = newCode();
  const hash = hashCode(key, code);
  if (!hash) throw new Error('no key');
  const { data, error } = await db.from('login_codes').insert({ email: key, code_hash: hash, expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString() }).select('id').single();
  if (error) throw error;
  if (await over(0)) {
    await db.from('login_codes').delete().eq('id', (data as { id: string }).id);
    return 'too-many';
  }
  return { code };
}

/**
 * Mails it. Runs AFTER the answer has gone out: whether the address already got its share of codes, from here or from the
 * sign-in, is not for the caller to know. Goes to an address in use as well; the one who reads it is told, with the right code.
 * Never throws, and logs no address.
 */
export async function mailSetCode(db: SupabaseClient, email: string, code: string): Promise<void> {
  try {
    const [here, signIn, day] = await Promise.all([
      counted(codes(db).like('email', `set-email:%:${about(email)}`).gte('created_at', since(SEND_WINDOW_MS))),
      counted(codes(db).eq('email', email).gte('created_at', since(SEND_WINDOW_MS))),
      counted(codes(db).like('email', `set-email:%:${about(email)}`).gte('created_at', since(DAY_MS))),
    ]);
    if (here + signIn > MAX_SENDS || day > ADDRESS_A_DAY) return void console.warn('[me/email] this address had its codes, not mailed');
    const mail = await notifyLoginCode({ email, code, unknownAddress: true, toSave: true });
    if (!mail.ok && mail.status !== 'skipped') console.error('[me/email] mail not accepted', mail.code);
  } catch (err) {
    console.error('[me/email] not mailed', (err as { code?: string } | null)?.code ?? 'failed');
  }
}

/** Another member (in any letters), old staff, somebody who asked to join, or an address that brings rights with it. */
async function taken(db: SupabaseClient, email: string): Promise<boolean> {
  if (await addressCarriesPowers(db, email)) return true;
  const [people, asked] = await Promise.all([
    rowsAtAddress(db.from('athletes').select('id, email'), 'email', email),
    rowsAtAddress(db.from('signup_requests').select('id, email').eq('status', 'pending'), 'email', email),
  ]);
  if (people.error || asked.error) throw people.error ?? asked.error;
  return people.data.length > 0 || asked.data.length > 0;
}

async function hasAddress(db: SupabaseClient, athleteId: string, email: string): Promise<boolean> {
  for (let tries = 0; tries < 2; tries++) {
    try {
      const { data, error } = await db.from('athletes').select('email').eq('id', athleteId).maybeSingle();
      if (!error) return (data as { email: string | null } | null)?.email === email;
    } catch { /* again */ }
  }
  console.error('[me/email] not known whether the address was saved', { athleteId });
  return false;
}

/** `in-use` is said only with the right code, so only to whoever reads that inbox. Nothing is ever moved or merged. */
export async function saveWithCode(db: SupabaseClient, athleteId: string, at: Standing, email: string, typed: unknown, device: string | null = null): Promise<'saved' | 'wrong' | 'used-up' | 'in-use' | 'changed'> {
  const key = keyOf(athleteId, email);
  const checked = await checkCode(db, key, typed);
  if (checked !== 'right') return checked;
  if (await taken(db, email)) {
    await spendCodes(db, key);
    return 'in-use';
  }
  // Who and when, before the address: with no such row nothing is saved, and the code still works.
  const noted = await noteEmailAdded(db, athleteId, device);
  // Only over the made-up address that was just read, while its Strava account is still on the row and the role is the same.
  const update = db.from('athletes').update({ email }).eq('id', athleteId).eq('email', at.madeUp).eq('strava_athlete_id', at.stravaId as number).eq('status', 'active');
  const { data, error } = await (async () => (at.role === null ? update.is('role', null) : update.eq('role', at.role)).select('id'))()
    .catch((e: unknown) => ({ data: null, error: e as { code?: string } }));
  if ((!error && !data?.length) || (error as { code?: string } | null)?.code === '23505') await forgetEmailAdded(db, noted);
  if (error && (error as { code?: string }).code !== '23505') {
    // No answer is not "not saved": the row says. Asked twice.
    if (!await hasAddress(db, athleteId, email)) throw error;
    await spendCodes(db, key).catch(() => {});
    return 'saved';
  }
  if (!error && !data?.length) return 'changed';
  // Saved, or taken in this very moment (the unique index): the code is used either way. A failed clean-up undoes nothing.
  await spendCodes(db, key).catch(() => console.warn('[me/email] the used code was not removed; it expires by itself'));
  return error ? 'in-use' : 'saved';
}
