import { errorCode } from '@/lib/errors/swallowed';
import type { createServerClient } from '@/lib/supabase/server';
import { pushReach } from '@/lib/push';
import { fetchAllRows } from '@/lib/supabase/paginate';

/**
 * The cron tick's batched reads (Q-048). The tick used to ask the database one question per
 * event / push / athlete inside its loops; each of these asks once for the whole list.
 *
 * A read that fails answers "nothing found" for its ids, never a throw: that is what the
 * per-row reads did (`count || 0`, `data || []`), and a tick must not die over one of them.
 */

type Db = ReturnType<typeof createServerClient>;

/** Ids per `IN (…)`: the list travels in the URL, so it can't grow without bound. */
export const IN_CHUNK = 100;

const LEDGER_PREFIX = '#ledger:';

/** Every row whose key is in `values`: de-duplicated, chunked, and paged past the 1000-row cap. A chunk that failed is
 *  left out; with `orThrow` it is an error. */
export async function readIn<T>(
  label: string,
  values: string[],
  page: (chunk: string[], from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
  opts: { orThrow?: boolean } = {},
): Promise<T[]> {
  const unique = [...new Set(values)];
  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += IN_CHUNK) chunks.push(unique.slice(i, i + IN_CHUNK));
  const rows = await Promise.all(chunks.map(async (chunk) => {
    try {
      return await fetchAllRows<T>((from, to) => page(chunk, from, to));
    } catch (err) {
      if (opts.orThrow) throw err;
      console.warn(`[cron/tick] batched read failed: ${label}`, errorCode(err));
      return [];
    }
  }));
  return rows.flat();
}

/**
 * Which of these ledger tags already fired (`scheduled_notifications.url = '#ledger:<tag>'`).
 * `kind` is the ledger's own: the tick's stages share 'training_before' (and count only
 * `status = 'sent'`, as `already` does); the setup snapshot and the closed-report push keep their own.
 *
 * A failed read answers "none fired". A loop that sends on that answer should ask its own
 * ledger again for a tag NOT in the set: one read per message really sent, none for the rest.
 */
export async function firedTags(
  db: Db,
  tags: string[],
  kind: 'training_before' | 'setup_snapshot' | 'review_resolved' = 'training_before',
): Promise<Set<string>> {
  const rows = await readIn<{ url: string }>(`ledger ${kind}`, tags.map((t) => LEDGER_PREFIX + t), (chunk, from, to) => {
    let q = db.from('scheduled_notifications').select('url').eq('kind', kind).in('url', chunk);
    if (kind === 'training_before') q = q.eq('status', 'sent');
    return q.order('id').range(from, to);
  });
  return new Set(rows.map((r) => r.url.slice(LEDGER_PREFIX.length)));
}

/** event id → the athletes registered or waitlisted for it. An event with none is absent. Throws when they could not be
 *  read: "nobody registered" would tell the ones who did that registration is closing. */
export async function registeredByEvent(db: Db, eventIds: string[]): Promise<Map<string, string[]>> {
  const rows = await readIn<{ event_id: string; athlete_id: string }>('event registrations', eventIds, (chunk, from, to) => db
    .from('event_registrations')
    .select('event_id, athlete_id')
    .in('event_id', chunk)
    .in('status', ['registered', 'waitlisted'])
    .order('id').range(from, to), { orThrow: true });
  const out = new Map<string, string[]>();
  for (const r of rows) {
    const list = out.get(r.event_id);
    if (list) list.push(r.athlete_id);
    else out.set(r.event_id, [r.athlete_id]);
  }
  return out;
}

/** event id → everybody who answered: coming, waiting, or not coming (a cancelled row). For a push to the ones who have not
 *  answered. Throws like registeredByEvent. */
export async function answeredByEvent(db: Db, eventIds: string[]): Promise<Map<string, string[]>> {
  const rows = await readIn<{ event_id: string; athlete_id: string }>('event answers', eventIds, (chunk, from, to) => db
    .from('event_registrations')
    .select('event_id, athlete_id')
    .in('event_id', chunk)
    .in('status', ['registered', 'waitlisted', 'cancelled'])
    .order('id').range(from, to), { orThrow: true });
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.event_id, [...(out.get(r.event_id) ?? []), r.athlete_id]);
  return out;
}

/**
 * The athletes among `athleteIds` a push can reach: with at least one web-push subscription,
 * and with `iphone` also those who have only the iPhone app. The setup snapshot picks push or
 * mail by this, so `iphone` sends to people who get nothing today: it is on only behind its
 * own switch (SNAPSHOT_IPHONE_KEY in the tick), which is the owner's to turn on.
 */
export async function athletesWithPush(db: Db, athleteIds: string[], { iphone = false }: { iphone?: boolean } = {}): Promise<Set<string>> {
  if (iphone && athleteIds.length) {
    const reach = await pushReach(athleteIds);
    if (reach) return new Set(reach.keys());
  }
  const rows = await readIn<{ athlete_id: string }>('push subscriptions', athleteIds, (chunk, from, to) => db
    .from('push_subscriptions')
    .select('athlete_id')
    .in('athlete_id', chunk)
    .order('id').range(from, to));
  return new Set(rows.map((r) => r.athlete_id));
}
