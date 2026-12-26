import type { SupabaseClient } from '@supabase/supabase-js';
import { switchedOn } from '@/lib/auth/sign-in-record';
import { readEnablementRows } from '@/lib/features/server';
import { isMissingColumn } from '@/lib/supabase/schema-drift';

/**
 * B17 (`merge_moves_apple`, off by default, resolved for the member whose row stays): when staff join two rows of one person,
 * the Apple sign-in goes to the row that stays, as the Strava one does. Only for a caller that asks for it (`moveApple`).
 *
 * All of it is one database function, `merge_athlete_rows_with_apple`: it checks, moves the sign-in, writes the two ids to
 * `athlete_merge_log` (`table_name = 'apple_sign_in'`) and calls `merge_athlete_rows` (097), in one transaction. So there is
 * no moment with the sign-in on both rows or on neither. It is not among the migrations: until it was run by hand, a merge of
 * a row with an Apple sign-in waits ('merge_not_ready') and every other merge is as before.
 *
 * Neither the Apple id nor a database message (it can quote a row) is ever logged or answered from here.
 */
export type MergeStop =
  /** The database function is not there yet. Nothing changed. */
  | 'merge_not_ready'
  /** The database said no, and would again: the two rows are for a person to look at. Nothing changed. */
  | 'merge_by_hand'
  /** It could not be checked. Nothing changed. */
  | 'merge_try_again'
  /** The row that goes is gone already. */
  | 'merge_already'
  /** No answer, or an error: all of it happened or none. */
  | 'merge_not_known';

export type MergePlan = 'as-before' | 'with-apple' | MergeStop;

/** Does this row have an Apple sign-in? Yes or no only. Not read = throws; no such column = no. */
async function hasApple(admin: SupabaseClient, athleteId: string): Promise<boolean> {
  const { data, error } = await admin.from('athletes').select('id').eq('id', athleteId).not('apple_sub', 'is', null).limit(1);
  if (error && isMissingColumn(error)) return false;
  if (error) throw error;
  return !!data?.length;
}
/** A merge without the function: only of a row that has no Apple sign-in to lose. */
async function unlessApple(admin: SupabaseClient, duplicateId: string, stop: MergeStop): Promise<'as-before' | MergeStop> {
  try { return (await hasApple(admin, duplicateId)) ? stop : 'as-before'; } catch { return 'merge_try_again'; }
}

/** Off = 'as-before', after one read of the switch. A switch that was not read stops only a row with an Apple sign-in. */
export async function planMerge(admin: SupabaseClient, duplicateId: string, realId: string): Promise<MergePlan> {
  const { on, unread } = await switchedOn('merge_moves_apple', admin, async () => realId);
  if (on) return 'with-apple';
  return unread ? unlessApple(admin, duplicateId, 'merge_try_again') : 'as-before';
}

/** Of these members, the ones it is on for: the staff screen says so before the press. Not read = none. */
export async function movesAppleFor(db: SupabaseClient, athleteIds: string[]): Promise<Set<string>> {
  const { rows, failed } = await readEnablementRows(['merge_moves_apple'], db).catch(() => ({ rows: [], failed: true }));
  if (failed || !rows?.some((r) => r.enabled)) return new Set();
  const ids = [...new Set(athleteIds)];
  const on = await Promise.all(ids.map(async (id) => (await switchedOn('merge_moves_apple', db, async () => id)).on));
  return new Set(ids.filter((_, i) => on[i]));
}

const NO_FUNCTION = ['PGRST202', '42883'];
/** RAISE EXCEPTION in either function: a rule said no, all of it was put back, and pressing again gives the same. */
const SAID_NO = 'P0001';

type MergeAnswer = { merged?: boolean; skipped?: string; refused?: string; apple_moved?: boolean };

/** 'merged', or 'as-before' (no function yet, and nothing of Apple on the row that goes), or why not. */
export async function mergeWithApple(admin: SupabaseClient, args: { p_dup: string; p_real: string; p_reason: string; p_require_synthetic_dup: boolean }): Promise<'merged' | 'as-before' | MergeStop> {
  const ids = { duplicateId: args.p_dup, realId: args.p_real };
  let out: MergeAnswer | null = null;
  let code: string | null = null;
  try {
    const { data, error } = await admin.rpc('merge_athlete_rows_with_apple', args);
    out = data as MergeAnswer | null;
    if (error) code = error.code || 'no answer';
  } catch { code = 'no answer'; }
  if (code && NO_FUNCTION.includes(code)) {
    console.error('merge: merge_athlete_rows_with_apple is not in this database yet');
    return unlessApple(admin, args.p_dup, 'merge_not_ready');
  }
  if (code === SAID_NO) {
    console.warn('merge: not done', { ...ids, code });
    return 'merge_by_hand';
  }
  if (code) {
    // An answer that was lost may have been a yes: then the row that goes is gone.
    const { data, error } = await (async () => admin.from('athletes').select('id').eq('id', args.p_dup).limit(1))().catch(() => ({ data: null, error: true }));
    const done = !error && data?.length === 0;
    console.error('merge: no clear answer', { ...ids, code, done });
    return done ? 'merged' : 'merge_not_known';
  }
  if (out?.merged) {
    console.info('merge: done', { ...ids, appleMoved: out.apple_moved === true });
    return 'merged';
  }
  console.warn('merge: not done', { ...ids, why: out?.refused ?? out?.skipped ?? 'unknown' });
  return out?.refused ? 'merge_by_hand' : out?.skipped ? 'merge_already' : 'merge_not_known';
}

/** For the staff member who pressed: what to do, not whose sign-in is where. */
export const MERGE_WORDS: Record<MergeStop, { text: string; status: number }> = {
  merge_not_ready: { text: 'אי אפשר לחבר את שני החשבונות האלה כרגע, כי החיבור עוד לא מוכן. שום דבר לא השתנה.', status: 503 },
  merge_by_hand: { text: 'אי אפשר לחבר את שני החשבונות האלה מכאן, צריך לבדוק אותם ידנית. שום דבר לא השתנה.', status: 409 },
  merge_try_again: { text: 'לא הצלחנו לבדוק את שני החשבונות. שום דבר לא השתנה, אפשר לנסות שוב.', status: 503 },
  merge_already: { text: 'החשבון השני כבר לא קיים. כדאי לרענן את המסך.', status: 409 },
  merge_not_known: { text: 'לא קיבלנו אישור שהחיבור הצליח. כדאי לרענן את המסך, ואם החשבונות עוד לא חוברו לנסות שוב.', status: 503 },
};
