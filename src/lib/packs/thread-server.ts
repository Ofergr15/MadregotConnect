import type { SupabaseClient } from '@supabase/supabase-js';
import { academyManagerSeatRoster, type Roster } from '@/lib/academy/thread-server';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { chatYouthIds } from '@/lib/youth/chat';
import { packLeaderIds, packMembers } from './server';
import { errorCode } from '@/lib/errors/swallowed';

export type { Roster };

/**
 * Who sits in a pack's chat: its active members, its leaders, every active club coach
 * (role coach / academy_coach; a removed coach leaves) and the manager seat. Null = no such pack.
 *
 * `complete` says whether every read behind `ids` succeeded. Only a complete roster may drive a
 * removal diff: a failed read (timeout, 5xx) reads as an empty list, and diffing against it would
 * eject every coach, leader and manager from the channel (Q29-2). A source whose table or column
 * isn't there yet (42P01 / 42703 — a migration not pasted) is empty AND complete: it holds nobody,
 * for certain, so the diff still runs. When a read fails, the others still count (adds stay
 * best-effort) but `complete` is false.
 *
 * Nobody under 21, and nobody without a birth date except staff (lib/youth/chat), whichever of the four reads named them. That read failing THROWS, also for the
 * adds: an adult waits, a minor is never put in the room. `young`: who was left out for that. `opts.youth`: the same read shared by a caller of many packs.
 */
export async function packThreadMembers(
  db: SupabaseClient, packId: string, opts: { youth?: Promise<Set<string>> } = {},
): Promise<(Roster & { young: string[] }) | null> {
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
  const seatRead = async () => {
    const seat = await academyManagerSeatRoster(db);
    if (!seat.complete) {
      const why = seat.errors.map((e) => String((e as { message?: unknown } | null)?.message ?? e)).join('; ');
      // Keep the ids that did read for the adds; the rejection marks the roster incomplete.
      throw Object.assign(new Error(`manager seat read failed: ${why}`), { partial: seat.ids });
    }
    return seat.ids;
  };
  const [results, youth] = await Promise.all([
    Promise.allSettled([
      packMembers(db, packId).then((ms) => ms.map((m) => m.athleteId)),
      packLeaderIds(db, packId, { strict: true }),
      coachesRead(),
      seatRead(),
    ]),
    opts.youth ?? chatYouthIds(db),
  ]);
  const all = [...new Set(results.flatMap((r) => (r.status === 'fulfilled'
    ? r.value
    : ((r.reason as { partial?: string[] } | null)?.partial ?? []))))].filter(Boolean);
  const ids = all.filter((id) => !youth.has(id));
  const young = all.filter((id) => youth.has(id));
  const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed.length) {
    console.warn('pack roster incomplete; stale-member removal skipped', packId, failed.map((f) => errorCode(f.reason)).join(', '));
    return { ids, young, complete: false };
  }
  return { ids, young, complete: true };
}
