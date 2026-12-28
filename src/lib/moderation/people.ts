import { STAFF_ROLES, SUPER_USER_EMAIL } from '@/lib/constants';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import type { createServerClient } from '@/lib/supabase/server';

type Db = ReturnType<typeof createServerClient>;

/** Who may decide about any report: the admins, by their role or beside it, and the super users. Or with them all who work with members. Active accounts only. Throws when not read. */
export async function staffIds(db: Db, adminsOnly: boolean): Promise<string[]> {
  const people = () => db.from('athletes').select('id, status, approved');
  const reads = await Promise.all([
    people().in('role', adminsOnly ? ['admin'] : STAFF_ROLES),
    people().contains('extra_roles', ['admin']),
    people().eq('is_super_user', true),
    people().eq('email', SUPER_USER_EMAIL),
  ]);
  const ids = new Set<string>();
  for (const { data, error } of reads) {
    if (error && !isMissingColumn(error)) throw error;
    for (const p of (data ?? []) as Array<{ id: string; status: string | null; approved: boolean | null }>) if ((p.status ?? 'active') === 'active' && p.approved !== false) ids.add(p.id.toLowerCase());
  }
  return [...ids];
}
