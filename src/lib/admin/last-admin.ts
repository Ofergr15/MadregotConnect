import type { createServerClient } from '@/lib/supabase/server';
import { isMissingColumn } from '@/lib/supabase/schema-drift';

type Db = ReturnType<typeof createServerClient>;

export const LAST_ADMIN = { error: 'The last admin cannot be removed.', code: 'last_admin' } as const;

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
