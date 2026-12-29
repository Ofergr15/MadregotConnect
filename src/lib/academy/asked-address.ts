import type { SupabaseClient } from '@supabase/supabase-js';
import { isSyntheticEmail } from '@/lib/academy/link';
import { errorCode } from '@/lib/errors/swallowed';

/** A step row that is no step: the address somebody already accepted asked for in the form. Kept in its `note`; readers of
 *  the steps pass over a stage they do not know, and an erased account's notes go with it (lib/account/self-erase/words). */
export const ASKED_ADDRESS = 'asked_address';

const norm = (e: string | null | undefined) => (e || '').trim().toLowerCase();

/** The form came with another address than the account's, which the form does not change. An account with no real address
 *  (a Strava sign-in) is held against its card's. */
export function addressKept(typed: string, account: string | null | undefined, card: string | null | undefined): boolean {
  const own = norm(isSyntheticEmail(account) ? card : account) || norm(card);
  return !!own && own !== norm(typed);
}

/** Keeps it on the card, for the staff who see that person's address there. The last one asked for stays. Nobody is told,
 *  and no address changes. One that is not an address, or is the card's own already, is not kept. */
export async function keepAskedAddress(supabase: SupabaseClient, cardId: string, typed: string, card: string | null | undefined): Promise<void> {
  const email = norm(typed);
  if (email.length > 254 || !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email) || email === norm(card)) return;
  const { error } = await supabase.from('academy_candidate_events').upsert(
    { candidate_id: cardId, stage: ASKED_ADDRESS, occurred_at: new Date().toISOString(), recorded_by: 'academy-form', note: email },
    { onConflict: 'candidate_id,stage' },
  );
  if (error) console.error('Academy register: asked address not kept:', errorCode(error));
}

type Step = { candidate_id: string; stage?: string | null; occurred_at?: string | null; note?: string | null };
type Card = { id: string; email?: string | null; athlete_id?: string | null };

/** By card: the address asked for and when. One that is the card's or the account's by now was dealt with. */
export async function askedAddresses(supabase: SupabaseClient, cards: Card[], steps: Step[]): Promise<Record<string, { email: string; at: string }>> {
  const asked = new Map(steps.filter((s) => s.stage === ASKED_ADDRESS && s.note).map((s) => [String(s.candidate_id), s]));
  const open = cards.filter((c) => asked.has(String(c.id)) && norm(asked.get(String(c.id))!.note) !== norm(c.email));
  if (!open.length) return {};
  const ids = open.flatMap((c) => (c.athlete_id ? [String(c.athlete_id)] : []));
  const { data, error } = ids.length ? await supabase.from('athletes').select('id, email').in('id', ids) : { data: [], error: null };
  if (error) console.error('candidates: account addresses not read:', errorCode(error));
  const account = new Map(((data ?? []) as Array<{ id: string; email: string | null }>).map((a) => [String(a.id), norm(a.email)]));
  return Object.fromEntries(open
    .map((c) => ({ c, s: asked.get(String(c.id))! }))
    .filter(({ c, s }) => account.get(String(c.athlete_id)) !== norm(s.note))
    .map(({ c, s }) => [String(c.id), { email: norm(s.note), at: String(s.occurred_at || '') }]));
}
