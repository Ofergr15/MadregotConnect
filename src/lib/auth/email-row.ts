import type { SupabaseClient } from '@supabase/supabase-js';
import { switchedOn } from '@/lib/auth/sign-in-record';
import { rowsAtAddress } from '@/lib/db/exact-address';

/**
 * The member whose stored address is this one in other letters ("Noa@x.com" for "noa@x.com"): `signin_any_case`, off by
 * default, resolved for the member found; with two or more, on for any of them counts.
 *
 * Ask only after the exact address found nobody: an exact match always decides. 'many' = two members or more, and then
 * it is nobody. Off, or a switch that was not read: null, and one small read. A member read that failed is thrown.
 */
export async function memberInOtherLetters(db: SupabaseClient, email: string): Promise<{ id: string } | 'many' | null> {
  let found: Array<{ id: string }> = [];
  let { on } = await switchedOn('signin_any_case', db, async () => {
    const { data, error } = await rowsAtAddress<{ id: string; email: string }>(db.from('athletes').select('id, email'), 'email', email.trim());
    if (error) throw Object.assign(new Error('member not read'), { code: error.code });
    found = data;
    return data[0]?.id ?? null;
  });
  for (const other of found.slice(1)) on ||= (await switchedOn('signin_any_case', db, async () => other.id)).on;
  if (!on || !found.length) return null;
  return found.length > 1 ? 'many' : { id: found[0].id };
}
