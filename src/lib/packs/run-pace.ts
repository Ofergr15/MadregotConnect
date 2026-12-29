/**
 * The pace of one run, hidden for others by the mechanism that was there: `hiddenFields` of the run's cards, which the feed, the run's page,
 * sharing and the records go by. Called by "hide my result from the pack" alone (./result-hidden).
 *
 * Every card of the run and of its copies, a deleted one too: the readers take whichever they find.
 *
 * Whose hide it is stands on the card itself (./pace-owner), written in the same write.
 */
import { readHiddenFields } from '@/lib/feed/project';
import { BY_PACK, isByPack, withoutOwner, type Payload } from '@/lib/packs/pace-owner';
import { hidesPace } from '@/lib/records/board';
import type { createServerClient } from '@/lib/supabase/server';

type Db = ReturnType<typeof createServerClient>;
interface Card { id: string; payload: Payload }

const isHidden = (c: Card) => readHiddenFields(c.payload).has('pace');
const listOf = (p: Payload): unknown[] => (Array.isArray(p?.hiddenFields) ? p.hiddenFields : []);

async function cards(db: Db, athleteId: string, column: 'activity_id' | 'id', ids: string[]): Promise<Card[]> {
  const { data, error } = await db.from('feed_items').select('id, payload').eq('author_athlete_id', athleteId).eq('type', 'activity').in(column, ids);
  if (error) throw error;
  return (data ?? []) as Card[];
}

const without = (p: Payload) => ({ ...withoutOwner(p), hiddenFields: listOf(p).filter((v) => v !== 'pace') });

/** Over the payload it was worked out from, as in PATCH /api/feed/items/[id]. `to` = null: nothing to change on that card. */
async function write(db: Db, athleteId: string, card: Card, to: (c: Card) => Payload): Promise<void> {
  let now: Card | undefined = card;
  for (let i = 0; i < 3 && now; i += 1) {
    const payload = to(now);
    if (!payload) return;
    const q = db.from('feed_items').update({ payload }).eq('id', now.id);
    const { data, error } = await (now.payload === null ? q.is('payload', null) : q.eq('payload', JSON.stringify(now.payload))).select('id');
    if (error) throw error;
    if (data?.length) return;
    [now] = await cards(db, athleteId, 'id', [card.id]);
  }
  if (now) throw Object.assign(new Error('the card kept changing'), { code: 'changed' });
}

/** A pace that is hidden already stays as it is, and whose it is too. */
export async function hidePaceOn(db: Db, athleteId: string, runs: string[]): Promise<void> {
  for (const c of await cards(db, athleteId, 'activity_id', runs)) {
    await write(db, athleteId, c, (x) => (isHidden(x) ? null : { ...x.payload, hiddenFields: [...listOf(x.payload), 'pace'], [BY_PACK]: true }));
  }
}

/** A pace the runner hides on every run stays hidden. Not read throws. */
async function hidesAlways(db: Db, athleteId: string): Promise<boolean> {
  const { data, error } = await db.from('athletes').select('default_hidden_fields').eq('id', athleteId).maybeSingle();
  if (error) throw error;
  return hidesPace((data as { default_hidden_fields?: unknown } | null)?.default_hidden_fields);
}

/** Only what "hide my result" hid. With a pace that is hidden on every run it stays, and is the runner's own from now on. */
export async function showPaceOn(db: Db, athleteId: string, runs: string[]): Promise<void> {
  const ours = (await cards(db, athleteId, 'activity_id', runs)).filter((c) => isByPack(c.payload));
  if (!ours.length) return;
  const always = await hidesAlways(db, athleteId);
  for (const c of ours) await write(db, athleteId, c, (x) => (!isByPack(x.payload) ? null : always ? withoutOwner(x.payload) : without(x.payload)));
}

/** Is the pace of this run hidden from others now, by whatever? */
export async function paceHiddenOn(db: Db, athleteId: string, runs: string[]): Promise<boolean> {
  return (await cards(db, athleteId, 'activity_id', runs)).some(isHidden) || hidesAlways(db, athleteId);
}
