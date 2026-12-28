import type { createServerClient } from '@/lib/supabase/server';

type Db = ReturnType<typeof createServerClient>;
type Was = { groupId: string; approved: boolean } | null;
export interface SeenPlacement {
  row: { event_id: string; athlete_id: string; group_id: string; source: string; approved: boolean; updated_at: string };
  was: Was;
}

/** What the screen said it read of one runner: a placement, null = none, undefined = it did not say. */
export function seenOf(was: unknown): Was | undefined {
  if (was === null) return null;
  const w = was as { groupId?: unknown; approved?: unknown } | undefined;
  return typeof w?.groupId === 'string' ? { groupId: w.groupId, approved: w.approved === true } : undefined;
}

/**
 * Writes the placements whose runner still stands where the screen read them. `changed` = the runners another coach placed
 * otherwise meanwhile: found before the write, nothing at all is written; in the very moment of it, they alone are not.
 */
export async function placeSeen(db: Db, eventId: string, list: SeenPlacement[]): Promise<{ changed?: string[]; error: { code?: string; message: string } | null }> {
  if (!list.length) return { error: null };
  const { data, error } = await db.from('event_group_assignments').select('athlete_id, group_id, approved').eq('event_id', eventId);
  if (error) return { error };
  const now = new Map((data ?? []).map((r) => [r.athlete_id as string, { groupId: r.group_id as string, approved: r.approved === true }]));
  const same = (a: Was | undefined, b: Was) => (a?.groupId ?? null) === (b?.groupId ?? null) && !!a?.approved === !!b?.approved;
  const sent = (p: SeenPlacement) => ({ groupId: p.row.group_id, approved: p.row.approved });
  const changed = list.filter((p) => !same(now.get(p.row.athlete_id), p.was) && !same(now.get(p.row.athlete_id), sent(p)));
  if (changed.length) return { changed: changed.map((p) => p.row.athlete_id), error: null };

  // Those who are where they are sent already need no write; the others go in one write for every "from here to there".
  const left = list.filter((p) => !same(now.get(p.row.athlete_id), sent(p)));
  const moves = new Map<string, SeenPlacement[]>();
  for (const p of left) {
    const key = JSON.stringify([p.was, sent(p)]);
    moves.set(key, [...(moves.get(key) ?? []), p]);
  }
  const written = new Set<string>();
  for (const all of moves.values()) {
    for (let i = 0; i < all.length; i += 100) {
      const part = all.slice(i, i + 100), { was, row } = part[0];
      const { data: done, error: failed } = was
        ? await db.from('event_group_assignments').update({ group_id: row.group_id, source: row.source, approved: row.approved, updated_at: row.updated_at })
          .eq('event_id', eventId).in('athlete_id', part.map((p) => p.row.athlete_id)).eq('group_id', was.groupId).eq('approved', was.approved).select('athlete_id')
        : await db.from('event_group_assignments').upsert(part.map((p) => p.row), { onConflict: 'event_id,athlete_id', ignoreDuplicates: true }).select('athlete_id');
      if (failed) return { error: failed };
      for (const r of done ?? []) written.add(r.athlete_id as string);
    }
  }
  return { changed: left.map((p) => p.row.athlete_id).filter((id) => !written.has(id)), error: null };
}
