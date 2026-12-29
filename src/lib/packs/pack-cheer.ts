/**
 * "Cheer the pack" (docs/contracts/pack-pace-view.md): the feed's ordinary cheer (`feed_likes`), given at once to one run of each person whose run
 * of the day the caller finds in the feed. No table and no notice of its own.
 *
 * A press is known by the time all its rows carry: that is what an undo takes off, so a cheer that was there before stays.
 */
import { notifyFeedInteraction } from '@/lib/feed/notify';
import { cheeredBy, packCheerCards } from '@/lib/packs/pace-view';
import type { createServerClient } from '@/lib/supabase/server';

type Db = ReturnType<typeof createServerClient>;
type Cards = Awaited<ReturnType<typeof packCheerCards>>;
/** Notices going out at once, and rows in one request. */
const AT_ONCE = 5;
const ROWS = 100;

export async function cheerPack(db: Db, callerId: string, cards: Cards): Promise<{ added: number; press: string | null; people: number; given: number }> {
  const had = await cheeredBy(db, callerId, cards.map((c) => c.itemId));
  const fresh = cards.filter((c) => !had.has(c.itemId));
  const press = new Date().toISOString();
  const added = new Set<string>();
  let failed: unknown = null;
  for (let i = 0; i < fresh.length && !failed; i += ROWS) {
    // Another press at the same moment: what it wrote is skipped, and only what this one wrote comes back.
    const { data, error } = await db.from('feed_likes')
      .upsert(fresh.slice(i, i + ROWS).map((c) => ({ feed_item_id: c.itemId, athlete_id: callerId, created_at: press })), { onConflict: 'feed_item_id,athlete_id', ignoreDuplicates: true })
      .select('feed_item_id');
    if (error) failed = error;
    for (const r of (data ?? []) as Array<{ feed_item_id: string }>) added.add(r.feed_item_id);
  }
  // Nothing was written: the caller is told so. With a part of it in, the answer says how many and the button stays open.
  if (failed && !added.size) throw failed;
  if (added.size) {
    // Best effort, as for one cheer: nobody's cheer is taken back for a notice that did not go.
    const actorName = await Promise.resolve(db.from('athletes').select('name').eq('id', callerId).maybeSingle())
      .then(({ data }) => (data as { name?: string | null } | null)?.name?.trim() || '', () => '');
    const told = cards.filter((c) => added.has(c.itemId));
    for (let i = 0; i < told.length; i += AT_ONCE) {
      await Promise.allSettled(told.slice(i, i + AT_ONCE).map((c) => notifyFeedInteraction({
        feedItemId: c.itemId, authorAthleteId: c.athleteId, actorAthleteId: callerId, actorName, kind: 'like', itemType: 'activity',
      })));
    }
  }
  return { added: added.size, press: added.size ? press : null, people: cards.length, given: had.size + added.size };
}

/** Takes off what these presses of the caller added, and nothing else. */
export async function uncheerPack(db: Db, callerId: string, presses: string[], cards: Cards): Promise<{ removed: number; people: number; given: number }> {
  const { data, error } = await db.from('feed_likes').delete().eq('athlete_id', callerId).in('created_at', presses).select('feed_item_id');
  if (error) throw error;
  return { removed: (data ?? []).length, people: cards.length, given: (await cheeredBy(db, callerId, cards.map((c) => c.itemId))).size };
}
