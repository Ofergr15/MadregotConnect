import { notifyAthlete, type NotifyAthleteOptions, type NotifyResult } from '@/lib/push';
import { alreadySentKeys, dedupKey } from '@/lib/notifications/dedup';

/**
 * A notification about something a client may send twice under one `clientId` (lib/api/client-id.ts).
 *
 * The saved row says that it was SAVED, not that anybody was told: the first request may have stopped in between. So the
 * inbox row carries the key of lib/notifications/dedup.ts, and a repeat tells whoever has no row with it. Not read = told
 * again: once too often is better than not at all.
 */
export interface Once {
  /** The saved row: nothing but the same id by the same person has it. */
  objectId: string;
  /** A repeat: when the first one was saved. */
  firstAt?: string | null;
}

/** No client id: null, and every notification is as it was. */
export const onceFor = (clientId: string | null, row: { id: string; created_at?: string | null }, repeat: boolean): Once | null =>
  (clientId ? { objectId: row.id, ...(repeat ? { firstAt: row.created_at ?? new Date(0).toISOString() } : {}) } : null);

/** The window of a repeat: since the first one was saved, and a minute for clocks that differ. */
export const windowOf = (once: Once) => (once.firstAt ? Math.max(1, Date.now() - (Date.parse(once.firstAt) || 0) + 60_000) : undefined);

/** A first request that is still at work writes its inbox rows last: give it a moment before asking who was told. */
export async function letFirstFinish(once: Once | null, waitMs = 2_000): Promise<void> {
  if (once?.firstAt && Date.now() - Date.parse(once.firstAt) < 30_000) await new Promise((r) => setTimeout(r, waitMs));
}

/** notifyAthlete, once per saved row and recipient. Null = this person was told the first time. */
export async function notifyOnce(opts: NotifyAthleteOptions, once: Once | null | undefined): Promise<NotifyResult | null> {
  const key = once ? dedupKey(opts.kind, once.objectId, opts.athleteId) : null;
  if (!once || !key) return notifyAthlete(opts);
  if (once.firstAt && (await alreadySentKeys([key], new Date(Date.now() - windowOf(once)!).toISOString())).has(key)) return null;
  return notifyAthlete({ ...opts, objectId: once.objectId, dedupKey: key });
}
