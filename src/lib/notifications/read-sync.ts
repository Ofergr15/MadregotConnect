import type { createServerClient } from '@/lib/supabase/server';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { isFeatureEnabled } from '@/lib/features/server';
import { isClubItem } from '@/lib/notifications/history';

/**
 * Owner 13.12 F3 — "mark all as read" syncs across devices (flag `notif_read_sync`, default off).
 *
 * Until now "mark all as read" was per device: the web kept the cleared ids in localStorage and the native
 * app kept its own, so the same member on a phone and a laptop saw two different inboxes. This stores, per
 * member and per inbox, WHEN they last marked it read (table `notification_read_state`, migration 417), and
 * derives unread from it on every device:
 *
 *   unread(item) = item.unread (the existing per-item flag: sent after athletes.notifications_seen_at)
 *                  AND item.sentAt > lastSeenAt[inboxOf(item)]
 *
 * so the per-item flags keep working exactly as before and this can only ever turn an unread row read —
 * never resurrect one. Two inboxes, the two tabs of /dashboard/notifications: `you` and `club`
 * (isClubItem). Contract: docs/native-contracts/notifications-read-sync.md.
 */

export const NOTIF_READ_SYNC_FEATURE = 'notif_read_sync' as const;
export const READ_STATE_TABLE = 'notification_read_state';

export const INBOXES = ['you', 'club'] as const;
export type InboxKind = (typeof INBOXES)[number];

export interface InboxReadState { lastSeenAt: string | null; lastSeenId: string | null }
export type ReadState = Record<InboxKind, InboxReadState>;

export const NEVER_MARKED: ReadState = Object.freeze({
  you: { lastSeenAt: null, lastSeenId: null },
  club: { lastSeenAt: null, lastSeenId: null },
}) as ReadState;

export const isInboxKind = (v: unknown): v is InboxKind => v === 'you' || v === 'club';

/** Which inbox (tab) an item lives in — the page's own rule. */
export const inboxOf = (it: { kind: string; toAll?: boolean }): InboxKind => (isClubItem(it) ? 'club' : 'you');

/** True when `sentAt` is at or before the inbox's mark. No mark, or no time on the item: not covered. */
function covered(sentAt: string | null | undefined, mark: string | null): boolean {
  if (!mark || !sentAt) return false;
  const s = Date.parse(sentAt), m = Date.parse(mark);
  return Number.isFinite(s) && Number.isFinite(m) && s <= m;
}

/** The inbox items with each inbox's mark applied. Only ever unread → read. Pure. */
export function applyReadState<T extends { kind: string; toAll?: boolean; sentAt: string; unread: boolean }>(items: T[], state: ReadState): T[] {
  return items.map((it) => (it.unread && covered(it.sentAt, state[inboxOf(it)].lastSeenAt) ? { ...it, unread: false } : it));
}

export interface UnreadCounts { you: number; club: number; total: number }

/** Unread rows per inbox, over items that already carry their final `unread`. Pure. */
export function unreadCounts(items: Array<{ kind: string; toAll?: boolean; unread: boolean }>): UnreadCounts {
  let you = 0, club = 0;
  for (const it of items) if (it.unread) { if (inboxOf(it) === 'club') club++; else you++; }
  return { you, club, total: you + club };
}

/**
 * The time a mark-all-read records: the newest item the device had on screen (`upTo`), so a notification that
 * arrived while the member was reading stays unread on the other device — else now. Never in the future.
 */
export function markTime(now: Date, upTo?: unknown): string {
  if (typeof upTo === 'string') {
    const t = Date.parse(upTo);
    if (Number.isFinite(t) && t <= now.getTime()) return new Date(t).toISOString();
  }
  return now.toISOString();
}

/** The rows → the state. Unknown inbox values are ignored. Pure. */
export function stateFromRows(rows: Array<{ inbox: string; last_seen_at: string | null; last_seen_id?: string | null }>): ReadState {
  const s: ReadState = { you: { ...NEVER_MARKED.you }, club: { ...NEVER_MARKED.club } };
  for (const r of rows) if (isInboxKind(r.inbox)) s[r.inbox] = { lastSeenAt: r.last_seen_at ?? null, lastSeenId: r.last_seen_id ?? null };
  return s;
}

type Db = ReturnType<typeof createServerClient>;

/** The member's state; `missing` = migration 417 not pasted (every inbox reads as never marked). */
export async function readStateFor(db: Db, athleteId: string): Promise<{ state: ReadState; missing: boolean }> {
  const { data, error } = await db.from(READ_STATE_TABLE).select('inbox, last_seen_at, last_seen_id').eq('athlete_id', athleteId);
  if (error) {
    if (isMissingTable(error)) return { state: NEVER_MARKED, missing: true };
    throw error;
  }
  return { state: stateFromRows((data ?? []) as Array<{ inbox: string; last_seen_at: string | null; last_seen_id?: string | null }>), missing: false };
}

/**
 * Mark `inboxes` read at `at`. Monotonic per inbox: a mark older than the stored one changes nothing (a delayed
 * request from a second device can't bring back rows the first already cleared). Returns the state after.
 */
export async function markAllRead(db: Db, athleteId: string, inboxes: readonly InboxKind[], at: string, lastSeenId: string | null): Promise<{ state: ReadState; missing: boolean }> {
  const cur = await readStateFor(db, athleteId);
  if (cur.missing) return cur;
  const rows = inboxes
    .filter((k) => !cur.state[k].lastSeenAt || Date.parse(cur.state[k].lastSeenAt!) < Date.parse(at))
    .map((inbox) => ({ athlete_id: athleteId, inbox, last_seen_at: at, last_seen_id: lastSeenId, updated_at: new Date().toISOString() }));
  if (rows.length) {
    const { error } = await db.from(READ_STATE_TABLE).upsert(rows, { onConflict: 'athlete_id,inbox' });
    if (error) {
      if (isMissingTable(error)) return { state: NEVER_MARKED, missing: true };
      throw error;
    }
  }
  const state: ReadState = { you: { ...cur.state.you }, club: { ...cur.state.club } };
  for (const r of rows) state[r.inbox] = { lastSeenAt: at, lastSeenId };
  return { state, missing: false };
}

/**
 * For GET /api/notifications/inbox: the owner's state when the flag is on for them, else null — and null means
 * the route does exactly what it did before (no extra read of the table). A failed read is also null: the
 * existing per-item flags are still right, just not synced.
 */
export async function readStateIfOn(db: Db, athleteId: string): Promise<ReadState | null> {
  try {
    if (!(await isFeatureEnabled(NOTIF_READ_SYNC_FEATURE, athleteId, db))) return null;
    return (await readStateFor(db, athleteId)).state;
  } catch {
    return null;
  }
}
