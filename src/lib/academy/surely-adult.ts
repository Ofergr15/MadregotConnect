import type { SupabaseClient } from '@supabase/supabase-js';
import { isUnder21 } from '@/lib/athletes/injury-right';
import { isU21 } from './u21';

interface Row { id: string; is_youth: boolean | null; role: string | null; extra_roles?: unknown; birth_date: string | null }

/**
 * Which of `ids` are surely not under 21: the row was read, neither the mark nor a role says so, and the birth date says 21 or more.
 * With no row or no birth date it is not known, and not known is not an adult. A read that failed, or a missing column, throws.
 */
export async function surelyNotU21(db: SupabaseClient, ids: string[]): Promise<Set<string>> {
  const { data, error } = await db.from('athletes').select('id, is_youth, role, extra_roles, birth_date').in('id', ids);
  if (error) throw error;
  const rows = (data || []) as unknown as Row[];
  return new Set(rows.filter((r) => r.is_youth === false && !!r.birth_date && !isU21(r) && !isUnder21(r)).map((r) => r.id));
}
