import type { SupabaseClient } from '@supabase/supabase-js';
import { createRateLimiter } from '@/lib/academy/intake';
import type { LockDb } from '@/lib/cron/lock';
import { hasStar } from '@/lib/signup';
import { isTodaysForm, readJoiner, withJoiner } from '@/lib/join-flow/joiner';
import { hashStatusSecret, statusSecretMatches } from '@/lib/onboarding/signup-status';
import { isMissingColumn } from '@/lib/supabase/schema-drift';

/**
 * Correcting a join request that is still waiting (POST /api/public/signup with `request`).
 *
 * The public form proves nothing about an address, so a resubmission by address writes nothing.
 * `request: { id, secret }` is the key that the submission that CREATED the row was handed once
 * (migration 189): whoever holds it sent that form, and may correct it. The same row changes; no
 * second row, no second mail or push. A request staff already decided is never touched.
 */
export interface CorrectionPatch {
  email: string;
  /** Absent = keep what is there. */
  group_id?: string | null;
  full_name?: string;
  phone?: string | null;
  intake?: Record<string, unknown>;
  apple_sub?: null;
  status_grant_used_at?: string;
}

export type CorrectionResult = 'updated' | 'not-found' | 'decided' | 'member' | 'email-in-queue' | 'too-many' | 'invalid-email' | 'proof-needed';

/** Corrections per request in an hour. */
export const CORRECTIONS_PER_HOUR = 5;
const HOUR_SEC = 3600;
const allowHere = createRateLimiter(CORRECTIONS_PER_HOUR, HOUR_SEC * 1000);

/**
 * The answer says whether an address is a member's or waiting, and a correction alerts nobody: without
 * a limit one key could test addresses in silence. Counted per request, for every try whose key fits.
 * Each server process counts its own, so the hour's five places are also held as leases that are never
 * given back (migration 355, lib/cron/lock.ts); where those do not answer, the process's count stands.
 */
export async function mayTryAgain(db: LockDb, id: string): Promise<boolean> {
  if (!allowHere(id)) return false;
  try {
    for (let n = 1; n <= CORRECTIONS_PER_HOUR; n++) {
      const { data } = await db.rpc('cron_lock_acquire', { p_name: `signup-correction:${id}:${n}`, p_holder: 'signup', p_ttl_seconds: HOUR_SEC });
      if (data !== false) return true;
    }
    return false;
  } catch {
    return true;
  }
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A row that was opened for somebody and never approved is not an account, as in the form itself (api/public/signup):
 * whose decision it is. null = an account, or not read, which is answered as an account.
 */
async function invitedRow(db: SupabaseClient, id: string): Promise<'club' | 'academy' | null> {
  const { data, error } = await db.from('athletes').select('status, approved, is_academy').eq('id', id).maybeSingle();
  if (error || !data || data.status !== 'invited' || data.approved === true) return null;
  return data.is_academy ? 'academy' : 'club';
}

/** Throws on a database error: never "corrected" when it was not. */
export async function correctPendingRequest(db: SupabaseClient, key: { id?: unknown; secret?: unknown }, patch: CorrectionPatch): Promise<CorrectionResult> {
  if (typeof key.id !== 'string' || !ID.test(key.id)) return 'not-found';
  let { data: row, error } = await db.from('signup_requests').select('id, email, status, status_secret_hash, intake').eq('id', key.id).maybeSingle();
  // Before 158 there are no answers, so none of them is from the new form.
  if (error?.code && ['42703', 'PGRST204'].includes(error.code)) {
    ({ data: row, error } = (await db.from('signup_requests').select('id, email, status, status_secret_hash').eq('id', key.id).maybeSingle()) as { data: typeof row; error: typeof error });
  }
  // No secret column (before 189) = nobody holds a valid secret.
  if (error && !['42703', 'PGRST204'].includes(error.code)) throw error;
  // An unknown id and a wrong secret are one answer, so the route cannot confirm an id.
  if (!row || !statusSecretMatches(key.secret, row.status_secret_hash as string | null)) return 'not-found';
  if (row.status !== 'pending') return 'decided';
  if (!(await mayTryAgain(db as unknown as LockDb, key.id.toLowerCase()))) return 'too-many';

  // A request from the new form (lib/join-flow), also while that is switched off: its address was proven by
  // a code and changes only with another code, and its answers hold what this form does not know.
  const joiner = readJoiner(row.intake);
  if (joiner && isTodaysForm(joiner)) {
    // Apple proved the address it was sent with. Another address is as good as before, and that proof does not speak for it.
    if (patch.intake) patch = { ...patch, intake: withJoiner(patch.intake, joiner) };
  } else if (joiner) {
    if (patch.email !== row.email) return 'proof-needed';
    const { intake: _kept, ...rest } = patch;
    patch = rest;
  }

  if (patch.email !== row.email) {
    if (hasStar(patch.email)) return 'invalid-email';
    const { data: member, error: memberError } = await db.from('athletes').select('id').eq('email', patch.email).maybeSingle();
    if (memberError) throw memberError;
    if (member) {
      const whose = await invitedRow(db, (member as { id: string }).id);
      if (whose === 'academy') return 'email-in-queue';
      if (whose !== 'club') return 'member';
      // The approval will find that row, and an Apple ID on it would open it: the form proves no address.
      // Nor is it the sender's to enter without a code.
      patch = { ...patch, apple_sub: null, status_grant_used_at: new Date().toISOString() };
    }
  }

  // Conditions in the write itself: a decision that lands since the read stands.
  const write = (values: CorrectionPatch) => db.from('signup_requests').update(values)
    .eq('id', key.id as string).eq('status', 'pending').eq('status_secret_hash', hashStatusSecret(key.secret as string)).select('id');
  let { data: written, error: writeError } = await write(patch);
  // Before 422 no Apple ID is kept anywhere.
  if (patch.apple_sub === null && isMissingColumn(writeError, 'apple_sub')) {
    const { apple_sub: _none, ...rest } = patch;
    ({ data: written, error: writeError } = await write(rest));
  }
  // One waiting request per address (083's partial unique index): that address has its own.
  if (writeError?.code === '23505') return 'email-in-queue';
  if (writeError) throw writeError;
  return written?.length ? 'updated' : 'decided';
}
