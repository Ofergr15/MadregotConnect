import type { createServerClient } from '@/lib/supabase/server';
import { isMissingColumn } from '@/lib/supabase/schema-drift';

type Db = ReturnType<typeof createServerClient>;

export const LAST_ADMIN = {
  error: 'אי אפשר להשאיר את המועדון בלי מנהל. קודם נותנים את התפקיד לעוד מישהו.',
  messageEn: 'The club cannot be left without an admin. Give the role to somebody else first.', code: 'last_admin',
} as const;

/**
 * Does somebody besides this person hold the admin role, as their role or beside it, on an account that can sign in today?
 * Not one that was invited and has not come in yet, is paused, was disconnected or removed, or was not approved.
 * Throws when it can't be read: the role then stays as it is.
 */
export async function anotherAdmin(db: Db, athleteId: string): Promise<boolean> {
  const [first, beside] = await Promise.all([
    db.from('athletes').select('id, status, approved').eq('role', 'admin'),
    db.from('athletes').select('id, status, approved').contains('extra_roles', ['admin']),
  ]);
  if (first.error) throw first.error;
  // Before migration 127 there is one role each.
  if (beside.error && !isMissingColumn(beside.error, 'extra_roles')) throw beside.error;
  const rows = [...(first.data ?? []), ...(beside.error ? [] : beside.data ?? [])] as Array<{ id: string; status: string | null; approved: boolean | null }>;
  return rows.some((r) => r.id !== athleteId && r.status === 'active' && r.approved !== false);
}

/**
 * The same question again, right after an admin role was taken off: two saves at one moment both had "yes" before either wrote.
 * Of two like that, the later one sees both writes here, so at least one puts its role back (both may: then nothing changed).
 * `putBack` returns the role, only while the row still holds what this save wrote, and says whether it is back.
 * Not read: it goes back too, and this throws, as when it can't be read before the save. Not back is said in any case.
 */
export const keepLastAdmin = (db: Db, athleteId: string, putBack: () => Promise<boolean>) => keepLast(() => anotherAdmin(db, athleteId), athleteId, putBack);

/** The rule itself, for whatever question says that somebody is left. */
export async function keepLast(isLeft: () => Promise<boolean>, athleteId: string, putBack: () => Promise<boolean>): Promise<'saved' | 'put_back' | 'not_put_back'> {
  let left = false;
  let unread: unknown = null;
  try { left = await isLeft(); } catch (err) { unread = err ?? new Error('the admins were not read'); }
  if (left) return 'saved';
  const back = await putBack();
  if (!back) console.error('[admin] the last one who runs the club was taken off and NOT put back:', athleteId, unread ?? '');
  if (unread && back) throw unread;
  return back ? 'put_back' : 'not_put_back';
}
