import type { SupabaseClient } from '@supabase/supabase-js';
import { heldRoles } from '@/lib/auth/roles';
import { isMissingColumn } from '@/lib/supabase/schema-drift';

interface U21Row { is_youth?: boolean | null; role?: string | null; extra_roles?: unknown }

/** Under 21 is a membership of its own: marked as youth, or holding the u21 role. Such a member has no academy track. */
export function isU21(row: U21Row): boolean {
  return row.is_youth === true || heldRoles(row.role, row.extra_roles).includes('u21');
}

/**
 * Which of `ids` are under 21, read now and not from the minute-old list of lib/youth/world. A column an older database
 * lacks marks nobody. Any other failure throws: the caller must not take "not read" for "nobody".
 */
export async function u21Among(db: SupabaseClient, ids: string[]): Promise<Set<string>> {
  // One is dropped at a time, extra_roles before role: a message about the first also contains the second.
  let columns = ['is_youth', 'extra_roles', 'role'];
  for (;;) {
    const { data, error } = await db.from('athletes').select(['id', ...columns].join(', ')).in('id', ids);
    if (!error) {
      const rows = (data || []) as unknown as Array<U21Row & { id: string }>;
      return new Set(rows.filter(isU21).map((r) => r.id));
    }
    const missing = columns.find((c) => isMissingColumn(error, c));
    if (!missing) throw error;
    columns = columns.filter((c) => c !== missing);
  }
}
