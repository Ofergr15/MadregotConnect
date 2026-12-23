import type { SupabaseClient } from '@supabase/supabase-js';
import { academyManagerSeatRoster, type Roster } from '@/lib/academy/thread-server';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { packLeaderIds, packMembers } from './server';

export type { Roster };

/**
 * Who sits in a pack's chat: its active members, its leaders (not a removed one), every active club coach
 * (role coach / academy_coach; a removed coach leaves) and the manager seat. Null = no such pack.
 *
 * `complete` says whether every read behind `ids` succeeded. Only a complete roster may drive a
 * removal diff: a failed read (timeout, 5xx) reads as an empty list, and diffing against it would
 * eject every coach, leader and manager from the channel (Q29-2). A source whose table or column
 * isn't there yet (42P01 / 42703 — a migration not pasted) is empty AND complete: it holds nobody,
 * for certain, so the diff still runs. When a read fails, the others still count (adds stay
 * best-effort) but `complete` is false.
 */
export async function packThreadMembers(db: SupabaseClient, packId: string): Promise<Roster | null> {
  const { data: pack, error: packErr } = await db.from('groups').select('id').eq('id', packId).maybeSingle();
  if (packErr) throw new Error(`groups read failed: ${packErr.message}`);
  if (!pack) return null;
  const coachesRead = async () => {
    const { data, error } = await db.from('athletes').select('id, status').in('role', ['coach', 'academy_coach']);
    if (error) {
      if (isSchemaMissing(error)) return [];
      throw new Error(`coaches read failed: ${error.message}`);
    }
    return ((data || []) as Array<{ id: string; status?: string | null }>)
      .filter((c) => (c.status ?? 'active') === 'active').map((c) => c.id);
  };
  // A leader's row in pack_leaders outlives a removal, so the person is asked too.
  const leadersRead = async () => {
    const ids = await packLeaderIds(db, packId, { strict: true });
    if (!ids.length) return ids;
    const { data, error } = await db.from('athletes').select('id, status').in('id', ids);
    if (error) throw Object.assign(new Error(`leaders read failed: ${error.message}`), { partial: ids });
    const gone = new Set(((data || []) as Array<{ id: string; status?: string | null }>).filter((r) => r.status === 'removed').map((r) => r.id));
    return ids.filter((id) => !gone.has(id));
  };
  const seatRead = async () => {
    const seat = await academyManagerSeatRoster(db);
    if (!seat.complete) {
      const why = seat.errors.map((e) => String((e as { message?: unknown } | null)?.message ?? e)).join('; ');
      // Keep the ids that did read for the adds; the rejection marks the roster incomplete.
      throw Object.assign(new Error(`manager seat read failed: ${why}`), { partial: seat.ids });
    }
    return seat.ids;
  };
  const results = await Promise.allSettled([
    packMembers(db, packId).then((ms) => ms.map((m) => m.athleteId)),
    leadersRead(),
    coachesRead(),
    seatRead(),
  ]);
  const ids = [...new Set(results.flatMap((r) => (r.status === 'fulfilled'
    ? r.value
    : ((r.reason as { partial?: string[] } | null)?.partial ?? []))))].filter(Boolean);
  const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed.length) {
    console.warn('pack roster incomplete; stale-member removal skipped', packId, failed.map((f) => String(f.reason?.message || f.reason)));
    return { ids, complete: false };
  }
  return { ids, complete: true };
}
