import type { SupabaseClient } from '@supabase/supabase-js';
import { devFixedCodeFor } from '@/lib/auth/dev-login';
import { CODE_TTL_MS, MAX_ATTEMPTS, hashCode, newCode, normaliseCode } from '@/lib/auth/email-code';
import { beingSent, boundHash, deviceOf, storedCodeMatches } from '@/lib/auth/code-binding';
import { notifyAdminJoinCodeLoad, notifyLoginCode } from '@/lib/email';
import { CODE_LIMITS, mayMailUnknown, reachedHalf } from './limits';
import { isKnown } from './person';

/**
 * Makes and mails a code. Runs AFTER the answer has gone out, so neither the answer nor its timing
 * can tell a known address from an unknown one. Unknown addresses share a total, so a flood of them
 * cannot use up the mail that members' codes need. Never throws; nothing here logs an address.
 */
export async function mailCode(db: SupabaseClient, email: string, device: string | null = null): Promise<void> {
  try {
    // Could not look = treated as unknown, which needs a count that works.
    const known = await isKnown(db, email).catch(() => false);
    if (!known) {
      const may = await mayMailUnknown(db, email);
      if (await reachedHalf(db)) await notifyAdminJoinCodeLoad();
      if (!may) return void console.warn('[join/code] over the total for unknown addresses, not mailed');
    }
    const code = devFixedCodeFor(email) ?? newCode();
    const hash = hashCode(email, code);
    if (!hash) throw new Error('no key');
    const { error } = await db.from('login_codes').insert({ email, code_hash: boundHash(email, hash, device), expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString() });
    if (error) throw error;
    const mail = await notifyLoginCode({ email, code, unknownAddress: !known });
    if (!mail.ok && mail.status !== 'skipped') console.error('[join/code] mail not accepted', mail.code);
  } catch (err) {
    console.error('[join/code] not sent', (err as { code?: string } | null)?.code ?? 'failed');
  }
}

/** Comparisons with codes of one address in a quarter of an hour, over every route that makes or checks codes. */
const GUESSES_A_QUARTER = MAX_ATTEMPTS * CODE_LIMITS.addressQuarter;
const QUARTER_MS = 15 * 60_000;

/**
 * Is this the code? A try is made only while the device's newest code (not one still being sent) is live and has tries
 * left (lib/auth/code-binding). It is charged to each of that device's live codes before anything is compared, only
 * while each count is still the one that was read, and only if it took a try of that newest code is it compared, with
 * the codes it charged and with the address's newest live code. So no code
 * of a device meets more than MAX_ATTEMPTS of that device's tries, whatever comes at once; where the caller passes
 * `mayCompare` (the sign-in routes), the newest code is also bounded by the day's tries over every device
 * (lib/auth/day-limits). The charges of this device's last quarter of
 * an hour are added up as well: at GUESSES_A_QUARTER nothing more is compared until it frees up. The price: five wrong
 * tries end every live code of that device. That is 'used-up', logged without the address; only today's route says
 * it apart from 'wrong'. Throws when it cannot read or write.
 */
export async function checkCode(db: SupabaseClient, email: string, typed: unknown, device: string | null = null): Promise<'right' | 'wrong' | 'used-up'> {
  const { answer } = await matchCode(db, email, typed, device);
  return answer === 'held' ? 'wrong' : answer;
}

/**
 * Whether a code of the address may still be tried in this quarter of an hour, read only: a live code is there and the
 * quarter's guesses are not used up. Asked before the day's count, so what the quarter-hour limits refuse uses nothing
 * of the day. matchCode still decides for itself.
 */
export async function mayTryCode(db: SupabaseClient, email: string, device: string | null = null): Promise<'yes' | 'no-code' | 'used-up'> {
  const { data, error } = await db.from('login_codes').select('code_hash, attempts, expires_at, created_at').eq('email', email)
    .gt('expires_at', new Date(Date.now() - QUARTER_MS + CODE_TTL_MS).toISOString()).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1000);
  if (error) throw error;
  const mine = deviceOf(email, device);
  const recent = ((data ?? []) as Array<{ code_hash: string; attempts: number; expires_at: string; created_at: string }>).filter((c) => mine(c.code_hash));
  if (GUESSES_A_QUARTER - recent.reduce((n, c) => n + c.attempts, 0) <= 0) {
    console.warn('[login-code] the guesses of a quarter of an hour are used up for one address');
    return 'used-up';
  }
  // The device's newest code decides, as on the sign-in route: once it is spent, the device asks for a new one.
  const newest = recent.find((c) => !beingSent(c));
  return newest && newest.attempts < MAX_ATTEMPTS && Date.parse(newest.expires_at) > Date.now() ? 'yes' : 'no-code';
}

/**
 * When the day's tries cannot be counted (lib/auth/day-limits): the charges of the last quarter of an hour over every
 * device of the address (fifteen, so about fifteen tries, or fewer with the sign-up flow's check, which charges every
 * live code of the device a try; spent rows such as a closed account's notice count too), as before the device key, so
 * nothing goes unbounded. It errs towards refusing. Asked after the try took its own
 * device's try, so the sum includes it. Many at once may all be told no then; each has used only its own device's try.
 */
export async function triesBoundedWhenUncounted(db: SupabaseClient, email: string): Promise<boolean> {
  const { data, error } = await db.from('login_codes').select('attempts').eq('email', email)
    .gte('created_at', new Date(Date.now() - QUARTER_MS).toISOString()).limit(1000);
  if (error) throw error;
  return ((data ?? []) as Array<{ attempts: number }>).reduce((n, c) => n + c.attempts, 0) <= MAX_ATTEMPTS * 3;
}

/** The same check, with the row of the code that was right. */
export async function matchCode(db: SupabaseClient, email: string, typed: unknown, device: string | null = null,
  mayCompare?: () => Promise<boolean>): Promise<{ answer: 'right'; id: string } | { answer: 'wrong' | 'used-up' | 'held' }> {
  const code = normaliseCode(typed);
  if (code.length !== 6) return { answer: 'wrong' };
  // Every code made in the last quarter of an hour: it expires CODE_TTL_MS after it was made.
  const { data, error } = await db.from('login_codes').select('id, code_hash, attempts, expires_at, created_at').eq('email', email)
    .gt('expires_at', new Date(Date.now() - QUARTER_MS + CODE_TTL_MS).toISOString()).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1000);
  if (error) throw error;
  const all = (data ?? []) as Array<{ id: string; code_hash: string; attempts: number; expires_at: string; created_at: string }>;
  const mine = deviceOf(email, device);
  const recent = all.filter((c) => mine(c.code_hash));
  const left = GUESSES_A_QUARTER - recent.reduce((n, c) => n + c.attempts, 0);
  if (left <= 0) {
    console.warn('[login-code] the guesses of a quarter of an hour are used up for one address');
    return { answer: 'used-up' };
  }
  const live = recent.filter((c) => c.attempts < MAX_ATTEMPTS && Date.parse(c.expires_at) > Date.now()).slice(0, left);
  // A try is made only while the device's newest code (not one still being sent) is live and has tries left.
  const newestOwn = live.indexOf(recent.find((c) => !beingSent(c)) as (typeof live)[number]);
  if (newestOwn < 0) return { answer: 'wrong' };
  const charged = await Promise.all(live.map(async (c) => {
    const { data: mine, error: chargeError } = await db.from('login_codes').update({ attempts: c.attempts + 1 })
      .eq('id', c.id).eq('attempts', c.attempts).select('id');
    if (chargeError) throw chargeError;
    return !!mine?.length;
  }));
  // Compared only when this try took a try of the device's newest code, as the sign-in route reads it.
  if (!charged[newestOwn]) return { answer: 'wrong' };
  // Asked only of a try that took one of this device's own tries (the day's count, lib/auth/day-limits). No = 'held'.
  if (mayCompare && !(await mayCompare())) return { answer: 'held' };
  // Charged to this device's own codes only, and compared with those and with the address's newest live code.
  const newest = all.find((c) => c.attempts < MAX_ATTEMPTS && Date.parse(c.expires_at) > Date.now());
  const compared = [...live.filter((_, i) => charged[i]), ...(newest && !mine(newest.code_hash) ? [newest] : [])];
  const right = compared.find((c) => storedCodeMatches(email, code, c.code_hash));
  return right ? { answer: 'right', id: right.id } : { answer: 'wrong' };
}

export interface SpentCode { id: string; email: string; code_hash: string; expires_at: string; attempts: number; created_at: string }

/**
 * One use: every code of the address goes, and the row of the one that was right comes back. null = another request
 * took it first, so of two at once with one code, one goes on. Throws when it could not be deleted.
 */
export async function takeCode(db: SupabaseClient, email: string, id: string): Promise<SpentCode | null> {
  const { data, error } = await db.from('login_codes').delete().eq('email', email)
    .select('id, email, code_hash, expires_at, attempts, created_at');
  if (error) throw error;
  return ((data ?? []) as SpentCode[]).find((c) => c.id === id) ?? null;
}

/**
 * What the code was taken for was not made, so it goes back exactly as it was: the same row, the same end time, the
 * same tries. Best effort, never throws; logs neither the address nor the code.
 */
export async function putCodeBack(db: SupabaseClient, code: SpentCode): Promise<void> {
  if (!(Date.parse(code.expires_at) > Date.now())) return;
  try {
    const { id, email, code_hash, expires_at, attempts, created_at } = code;
    const { error } = await db.from('login_codes').insert({ id, email, code_hash, expires_at, attempts, created_at });
    if (error) console.error('[login-code] the code was not put back', error.code);
  } catch {
    console.error('[login-code] the code was not put back');
  }
}

/** One use: every code of the address goes. */
export async function spendCodes(db: SupabaseClient, email: string): Promise<void> {
  const { error } = await db.from('login_codes').delete().eq('email', email);
  if (error) throw error;
}
