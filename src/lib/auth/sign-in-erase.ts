import type { SupabaseClient } from '@supabase/supabase-js';
import { keyed } from '@/lib/join-flow/limits';
import { isMissingTable } from '@/lib/supabase/schema-drift';

/** One row for each recorded sign-in (lib/auth/sign-in-record). Here: how an address is kept in it, and how it is erased. */
export const SIGN_IN_TABLE = 'sign_in_sessions';

/** The table never holds an address, only this. null = the server has no key: nothing is recorded. */
export function signInAddressHash(email: string): string | null {
  try { return keyed('sign_in_address', email.trim().toLowerCase()); } catch { return null; }
}

/**
 * The sign-ins at these addresses that name no member. The ones that do go with the member's row (cascade), so somebody
 * else who shares the address keeps theirs. Returns what failed; no table = nothing to erase. Never throws.
 */
export async function eraseSignInsAt(db: SupabaseClient, emails: Array<string | null | undefined>): Promise<string[]> {
  const addresses = [...new Set(emails.filter((e): e is string => !!e).map((e) => e.trim().toLowerCase()))];
  const hashes = addresses.map(signInAddressHash).filter((h): h is string => !!h);
  if (!addresses.length) return [];
  let error: { code?: string; message?: string } | null = null;
  for (let tries = 0; tries < 2; tries++) {
    try {
      if (!hashes.length) {
        // No key now. Rows from when there was one cannot be found by the address: say so, if there are any.
        const left = await db.from(SIGN_IN_TABLE).select('session_id').is('athlete_id', null).limit(1);
        error = left.error ?? (left.data?.length ? { message: 'no key' } : null);
      } else {
        ({ error } = await db.from(SIGN_IN_TABLE).delete().in('auth_email_hash', hashes).is('athlete_id', null));
      }
    } catch (err) { error = { message: (err as Error)?.message || 'failed' }; }
    if (!error || isMissingTable(error)) return [];
  }
  return [`${SIGN_IN_TABLE}: ${error?.message ?? 'failed'}`];
}

/** After an admin delete of the member's row: a failure is only a log line, like the other leftovers of such a delete. */
export async function eraseSignInsAfterDelete(db: SupabaseClient, id: string, emails: Array<string | null | undefined>): Promise<void> {
  const failed = await eraseSignInsAt(db, emails);
  if (failed.length) console.error(`[delete] ${id}: sign-in rows left:`, failed.join('; '));
}
