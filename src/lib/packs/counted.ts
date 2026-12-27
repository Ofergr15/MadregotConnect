import type { SupabaseClient } from '@supabase/supabase-js';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { COACH_ID } from '@/lib/constants';
import { clubSwitchOn } from '@/lib/features/club-switch';

export interface CountedMember { id: string; group_id: string | null }

/**
 * Who counts in "how many in the pack" (switch `pack_count_one_rule`): active and approved, whatever their role. A test
 * account counts only in a pack that has nobody else (the App Review demo). Counts only: who gets a workout or a message
 * is still `packMembers`. null = the switch is off, and each screen counts as it did. A failed read throws.
 */
export async function countedMembers(db: unknown): Promise<CountedMember[] | null> {
  if (!(await clubSwitchOn('pack_count_one_rule', db as never))) return null;
  const client = db as SupabaseClient;
  const [{ data, error }, testIds] = await Promise.all([
    client.from('athletes').select('id, group_id, status, approved').eq('coach_id', COACH_ID).eq('status', 'active'),
    testAccountIds(client, { orThrow: true }),
  ]);
  if (error) throw error;
  const members = ((data || []) as Array<CountedMember & { status?: string | null; approved?: boolean | null }>)
    .filter((a) => a.approved !== false && (a.status ?? 'active') === 'active');
  const real = new Set(members.filter((a) => !testIds.has(a.id)).map((a) => a.group_id));
  return members
    .filter((a) => !testIds.has(a.id) || (a.group_id !== null && !real.has(a.group_id)))
    .map((a) => ({ id: a.id, group_id: a.group_id }));
}

/** Members per pack id. */
export function countByPack(members: CountedMember[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const m of members) if (m.group_id) counts.set(m.group_id, (counts.get(m.group_id) ?? 0) + 1);
  return counts;
}
