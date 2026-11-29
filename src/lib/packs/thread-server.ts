import type { SupabaseClient } from '@supabase/supabase-js';
import { academyManagerSeatIds } from '@/lib/academy/thread-server';
import { packLeaderIds, packMembers } from './server';

/**
 * Rosters built from reads that ALL succeeded. Only these may drive a removal diff: a failed read
 * (timeout, 5xx) reads as an empty list, and diffing against it would eject every coach, leader
 * and manager from the channel (Q29-2). Anything not in here — a partial roster, a hand-built
 * array — is add-only.
 */
const completeRosters = new WeakSet<readonly string[]>();

/** Mark a roster as the result of reads that all succeeded (exported for tests). */
export function markRosterComplete<T extends readonly string[]>(ids: T): T {
  completeRosters.add(ids);
  return ids;
}

export function isCompleteRoster(ids: readonly string[]): boolean {
  return completeRosters.has(ids);
}

/**
 * Who sits in a pack's chat: its active members, its leaders, every active club coach
 * (role coach / academy_coach; a removed coach leaves) and the manager seat. Null = no such pack.
 * When one of the reads fails, the others still count (adds stay best-effort) but the roster is
 * not marked complete, so nobody is removed on the strength of it.
 */
export async function packThreadMembers(db: SupabaseClient, packId: string): Promise<string[] | null> {
  const { data: pack, error: packErr } = await db.from('groups').select('id').eq('id', packId).maybeSingle();
  if (packErr) throw new Error(`groups read failed: ${packErr.message}`);
  if (!pack) return null;
  const coachesRead = async () => {
    const { data, error } = await db.from('athletes').select('id, status').in('role', ['coach', 'academy_coach']);
    if (error) throw new Error(`coaches read failed: ${error.message}`);
    return ((data || []) as Array<{ id: string; status?: string | null }>)
      .filter((c) => (c.status ?? 'active') === 'active').map((c) => c.id);
  };
  const results = await Promise.allSettled([
    packMembers(db, packId).then((ms) => ms.map((m) => m.athleteId)),
    packLeaderIds(db, packId, { strict: true }),
    coachesRead(),
    academyManagerSeatIds(db, { strict: true }),
  ]);
  const ids = [...new Set(results.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])))].filter(Boolean);
  const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed.length) {
    console.warn('pack roster incomplete; stale-member removal skipped', packId, failed.map((f) => String(f.reason?.message || f.reason)));
    return ids;
  }
  return markRosterComplete(ids);
}
