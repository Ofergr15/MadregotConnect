import type { SupabaseClient } from '@supabase/supabase-js';
import { SIGN_IN_TABLE, signInAddressHash } from '@/lib/auth/sign-in-erase';
import { switchedOn, type SignInWay } from '@/lib/auth/sign-in-record';

/**
 * Which of a member's addresses were proven to be theirs: a code that was mailed to that very address was typed by somebody who
 * then signed in as this member. The proof is the row of that sign-in (`sign_in_sessions`, lib/auth/sign-in-record).
 *
 * Not a proof, on purpose: an address on the member's row or in the session (staff may have typed it), Strava (it gives none), and
 * Apple (the session gets the address of the row, also when the member was found by the Apple ID alone).
 */
const PROVES_ADDRESS: SignInWay[] = ['email_code', 'join_code'];

/** Only ever a part of `emails`. Not read, no table, no key = none is proven. Never throws. */
export async function provenAddresses(db: SupabaseClient, athleteId: string, emails: Array<string | null | undefined>): Promise<string[]> {
  const byHash = new Map<string, string>();
  for (const email of emails) {
    const hash = email ? signInAddressHash(email) : null;
    if (email && hash) byHash.set(hash, email);
  }
  if (!byHash.size) return [];
  try {
    const { data, error } = await db.from(SIGN_IN_TABLE).select('auth_email_hash')
      .eq('athlete_id', athleteId).in('way', PROVES_ADDRESS).in('auth_email_hash', [...byHash.keys()]);
    if (error) throw error;
    const seen = new Set(((data ?? []) as Array<{ auth_email_hash: string }>).map((r) => r.auth_email_hash));
    return [...byHash].filter(([hash]) => seen.has(hash)).map(([, email]) => email);
  } catch (err) {
    console.warn('[account/delete] the proven addresses were not read', { athleteId, code: (err as { code?: string } | null)?.code ?? 'failed' });
    return [];
  }
}

/** `self_delete_proven_address`, for this member. A switch that was not read counts as on: then less is looked up, never more. */
export async function onlyProvenAddress(db: SupabaseClient, athleteId: string): Promise<boolean> {
  try {
    const { on, unread } = await switchedOn('self_delete_proven_address', db, async () => athleteId);
    return on || unread;
  } catch { return true; }
}
