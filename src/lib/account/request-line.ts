import { errorCode } from '@/lib/errors/swallowed';
import type { SupabaseClient } from '@supabase/supabase-js';

/** A deletion request as a line of the staff's report list: the kind and the urgency the website always gave it.
 *  No name in the words: a deletion clears the row's own name and address, and not its text. */
export const requestLine = (athleteId: string | null) => ({
  message: 'בקשה למחיקת חשבון', category: 'account', priority: 'high', context: { kind: 'delete-account', athleteId },
});

/** Is this row a deletion request? Only the club's admins see those (`isAdminCaller`). Either mark is enough: a row written
 *  before migration 093 has no context. */
export function isDeletionLine(row: { category?: unknown; context?: unknown } | null | undefined): boolean {
  return row?.category === 'account' || (row?.context as { kind?: unknown } | null | undefined)?.kind === 'delete-account';
}

/** For a count by somebody who is not an admin: `.or(NOT_DELETION)`. */
export const NOT_DELETION = 'category.is.null,category.neq.account';

/** The member took the request back: their open lines are closed as `denied`, which tells nobody. Never throws. */
export async function closeRequestLines(db: SupabaseClient, athleteId: string): Promise<void> {
  try {
    const { error } = await db.from('feedback').update({ status: 'denied' })
      .eq('athlete_id', athleteId).eq('category', 'account').or('status.is.null,status.in.(new,idea,sprint)');
    if (error) console.error('[account/delete-request] the line of a cancelled request stays open:', errorCode(error));
  } catch (err) {
    console.error('[account/delete-request] the line of a cancelled request stays open:', errorCode(err));
  }
}

/** Is a line of theirs still open there? null = not read. Never throws. */
export async function lineState(db: SupabaseClient, athleteId: string): Promise<boolean | null> {
  try {
    const { data, error } = await db.from('feedback').select('id')
      .eq('athlete_id', athleteId).eq('category', 'account').or('status.is.null,status.in.(new,idea,sprint)').limit(1);
    if (!error) return !!data?.length;
    console.error('[account/delete-request] their line was not read:', errorCode(error));
  } catch (err) {
    console.error('[account/delete-request] their line was not read:', errorCode(err));
  }
  return null;
}

/** The same for whoever is about to write one: not read = no, a second line is better than none. */
export const lineIsOpen = async (db: SupabaseClient, athleteId: string): Promise<boolean> => (await lineState(db, athleteId)) === true;

/**
 * Puts a new request in that list (`feedback`), so it is seen also when the alert was missed. The row is the one
 * POST /api/feedback writes, for the same readers. No mail and no push. Never throws: the request stands without it.
 * Says whether it was written.
 */
export async function listRequest(db: SupabaseClient, who: { athleteId: string; name: string | null; email: string | null; group: string | null }): Promise<boolean> {
  const { context, ...line } = requestLine(who.athleteId);
  const row = { ...line, athlete_id: who.athleteId, athlete_name: who.name || who.email || 'Anonymous', athlete_email: who.email, group_name: who.group, image_url: null };
  try {
    let { error } = await db.from('feedback').insert({ ...row, context });
    // Migration 093 (context) is not applied: the line without it.
    if (error?.code === '42703' || error?.code === 'PGRST204') ({ error } = await db.from('feedback').insert(row));
    if (!error) return true;
    console.error('[account/delete-request] not in the report list:', errorCode(error));
  } catch (err) {
    console.error('[account/delete-request] not in the report list:', errorCode(err));
  }
  return false;
}
