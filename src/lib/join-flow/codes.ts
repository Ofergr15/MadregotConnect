import type { SupabaseClient } from '@supabase/supabase-js';
import { devFixedCodeFor } from '@/lib/auth/dev-login';
import { CODE_TTL_MS, MAX_ATTEMPTS, codeMatches, hashCode, newCode, normaliseCode } from '@/lib/auth/email-code';
import { notifyAdminJoinCodeLoad, notifyLoginCode } from '@/lib/email';
import { CODE_LIMITS, mayMailUnknown, reachedHalf } from './limits';
import { isKnown } from './person';

/**
 * Makes and mails a code. Runs AFTER the answer has gone out, so neither the answer nor its timing
 * can tell a known address from an unknown one. Unknown addresses share a total, so a flood of them
 * cannot use up the mail that members' codes need. Never throws; nothing here logs an address.
 */
export async function mailCode(db: SupabaseClient, email: string): Promise<void> {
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
    const { error } = await db.from('login_codes').insert({ email, code_hash: hash, expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString() });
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
 * Is this the code? A try is charged to every live code of the address before anything is compared, only
 * while each count is still the one that was read, and only charged codes are compared. So no code meets
 * more than MAX_ATTEMPTS typed ones, whatever comes at once. Codes that today's sign-in mailed count too, so
 * the charges of the last quarter of an hour are added up as well: at GUESSES_A_QUARTER nothing more is
 * compared until it frees up. The price: five wrong tries end every live code.
 * That is 'used-up', logged without the address; only today's route says it apart from 'wrong'.
 * An older live code counts, as in today's sign-in. Throws when it cannot read or write.
 */
export async function checkCode(db: SupabaseClient, email: string, typed: unknown): Promise<'right' | 'wrong' | 'used-up'> {
  const code = normaliseCode(typed);
  if (code.length !== 6) return 'wrong';
  // Every code made in the last quarter of an hour: it expires CODE_TTL_MS after it was made.
  const { data, error } = await db.from('login_codes').select('id, code_hash, attempts, expires_at').eq('email', email)
    .gt('expires_at', new Date(Date.now() - QUARTER_MS + CODE_TTL_MS).toISOString()).order('created_at', { ascending: false }).limit(1000);
  if (error) throw error;
  const recent = (data ?? []) as Array<{ id: string; code_hash: string; attempts: number; expires_at: string }>;
  const left = GUESSES_A_QUARTER - recent.reduce((n, c) => n + c.attempts, 0);
  if (left <= 0) {
    console.warn('[login-code] the guesses of a quarter of an hour are used up for one address');
    return 'used-up';
  }
  const live = recent.filter((c) => c.attempts < MAX_ATTEMPTS && Date.parse(c.expires_at) > Date.now()).slice(0, left);
  const charged = await Promise.all(live.map(async (c) => {
    const { data: mine, error: chargeError } = await db.from('login_codes').update({ attempts: c.attempts + 1 })
      .eq('id', c.id).eq('attempts', c.attempts).select('id');
    if (chargeError) throw chargeError;
    return !!mine?.length;
  }));
  return live.some((c, i) => charged[i] && codeMatches(email, code, c.code_hash)) ? 'right' : 'wrong';
}

/** One use: every code of the address goes. */
export async function spendCodes(db: SupabaseClient, email: string): Promise<void> {
  const { error } = await db.from('login_codes').delete().eq('email', email);
  if (error) throw error;
}
