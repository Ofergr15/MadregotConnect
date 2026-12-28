import { createHash } from 'node:crypto';
import { createServerClient } from '@/lib/supabase/server';
import { errorCode, noteSwallowed } from '@/lib/errors/swallowed';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { tickLedger } from '@/lib/cron/tick-ledger';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { alreadySentKeys, dedupKey } from './dedup';

/**
 * WAS THIS TOLD ALREADY, for an action that is saved first and told after.
 *
 * Sent again (a second tap, a resend after a lost answer), the action finds its own result saved. That alone does not
 * say that anybody heard of it: the server may have stopped between the two. So each message carries a key on its inbox
 * row (dedup.ts, migration 400), and a repeat asks for the rows. No row, or not read: told.
 */
export interface Told {
  /** What the message is about, its content included, so that a changed one is another message. */
  objectId: string;
  /** The same action was saved before: only whoever has no row is told. */
  again?: boolean;
  /** Rows from before this do not count. */
  since?: string;
  /** `objectId` is "what:content", and only the LAST message about that thing says what they know (`told_by_last_message`). */
  byLast?: true;
}

/** "The same again" for an action that may also be repeated on purpose. */
export const REPEAT_MS = 2 * 60_000;
export const repeatSince = (now = Date.now()): string => new Date(now - REPEAT_MS).toISOString();

/** The words or numbers of a message, short enough for a key. */
export const contentKey = (...parts: unknown[]): string =>
  createHash('sha256').update(JSON.stringify(parts.map((p) => p ?? null)), 'utf8').digest('hex').slice(0, 16);

/** What a send carries so that a repeat can find it. */
export const keyed = (kind: string, objectId: string, recipientId: string) => ({ objectId, dedupKey: dedupKey(kind, objectId, recipientId) });

/** The first request may still be sending: a double tap. */
const STILL_SENDING_MS = 1_500;

/** Of `ids`, whoever has no row of this message. */
export async function stillToTell(kind: string, told: Pick<Told, 'objectId' | 'since' | 'byLast'>, ids: string[]): Promise<string[]> {
  const never = await neverTold(kind, told, ids);
  if (!told.byLast || never.length === ids.length) return never;
  return [...never, ...await lastHeardOther(kind, told.objectId, ids.filter((id) => !never.includes(id)))];
}

/**
 * Of `ids`, who did hear this, and after it something else about the same thing: A, then B, then A again, and the server
 * stopped before telling. What they heard last is B. No new field is needed for it, the messages themselves say it.
 *
 * Once for each such change: a ledger row named after that last message, so a repeat, or another server, finds it taken.
 * Off, or not read: nobody, as before.
 */
async function lastHeardOther(kind: string, objectId: string, ids: string[]): Promise<string[]> {
  const about = objectId.slice(0, objectId.lastIndexOf(':') + 1);
  if (!ids.length || about.length < 2) return [];
  try {
    const db = createServerClient();
    if (!(await clubSwitchOn('told_by_last_message', db))) return [];
    const other = async (of: string[]) => {
      const rows = await fetchAllRows<{ id: string; audience_id: string | null; dedup_key: string | null }>((a, b) => db.from('scheduled_notifications')
        .select('id, audience_id, dedup_key').eq('kind', kind).in('audience_id', of).like('dedup_key', `${kind}:${about}%`)
        .order('created_at', { ascending: false }).order('id').range(a, b) as never);
      const last = new Map<string, { id: string; key: string | null }>();
      for (const r of rows) if (r.audience_id && !last.has(r.audience_id)) last.set(r.audience_id, { id: r.id, key: r.dedup_key });
      return of.flatMap((id) => {
        const heard = last.get(id);
        return heard && heard.key !== dedupKey(kind, objectId, id) ? [{ id, after: heard.id }] : [];
      });
    };
    const first = await other(ids);
    if (!first.length) return [];
    await new Promise((done) => setTimeout(done, STILL_SENDING_MS));
    const ledger = tickLedger(db, (step, err) => noteSwallowed(`notifications.told ${step}`, err));
    const out: string[] = [];
    for (const { id, after } of await other(first.map((f) => f.id))) {
      const tag = `told-last:${after}`;
      if (!(await ledger.claimFired(tag))) continue;
      await ledger.markFired(tag, 1);
      out.push(id);
    }
    return out;
  } catch (err) {
    console.error('notifications.told: the last message was not read:', errorCode(err));
    return [];
  }
}

async function neverTold(kind: string, told: Pick<Told, 'objectId' | 'since'>, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const left = async () => {
    const sent = await alreadySentKeys(ids.map((id) => dedupKey(kind, told.objectId, id) ?? ''), told.since ?? new Date(0).toISOString());
    return ids.filter((id) => !sent.has(dedupKey(kind, told.objectId, id) ?? ''));
  };
  if (!(await left()).length) return [];
  await new Promise((done) => setTimeout(done, STILL_SENDING_MS));
  return left();
}
