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
    if (error) console.error('[account/delete-request] the line of a cancelled request stays open:', error.code, error.message);
  } catch (err) {
    console.error('[account/delete-request] the line of a cancelled request stays open:', (err as Error)?.message);
  }
}

/**
 * Puts a new request in that list (`feedback`), so it is seen also when the alert was missed. The row is the one
 * POST /api/feedback writes, for the same readers. No mail and no push. Never throws: the request stands without it.
 */
export async function listRequest(db: SupabaseClient, who: { athleteId: string; name: string | null; email: string | null; group: string | null }): Promise<void> {
  const { context, ...line } = requestLine(who.athleteId);
  const row = { ...line, athlete_id: who.athleteId, athlete_name: who.name || who.email || 'Anonymous', athlete_email: who.email, group_name: who.group, image_url: null };
  try {
    let { error } = await db.from('feedback').insert({ ...row, context });
    // Migration 093 (context) is not applied: the line without it.
    if (error?.code === '42703' || error?.code === 'PGRST204') ({ error } = await db.from('feedback').insert(row));
    if (error) console.error('[account/delete-request] not in the report list:', error.code, error.message);
  } catch (err) {
    console.error('[account/delete-request] not in the report list:', (err as Error)?.message);
  }
}
