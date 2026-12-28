// Web group chat (task 245) — the pure half of /chat and /chat/<groupId>: what the list's badge
// says, how a mute toggle changes the list before the server answers, and what a Stream message
// becomes on screen. The pages are thin; everything decided here is pinned by groupChatWeb.test.ts.

import type { ChatRow } from './logic';
import { reactionChips, type ReactionChip, type ReactionFieldsLike } from './reactions';

export interface ChatList {
  chats: ChatRow[];
  /** Server total, muted chats left out (GET /api/group-chat). */
  unreadTotal: number;
  streamError: string | null;
}

/**
 * The row's badge. A muted chat still shows how many it has — in grey, "quiet" — so the member
 * knows it is alive without being called to it (WhatsApp's muted badge). Nothing unread: no badge.
 */
export function badgeOf(row: Pick<ChatRow, 'unread' | 'muted'>): { count: string; quiet: boolean } | null {
  if (!row.unread || row.unread < 0) return null;
  return { count: row.unread > 99 ? '99+' : String(row.unread), quiet: !!row.muted };
}

/** The list after one toggle, total recomputed the server's way (muted rows don't count). */
export function withMuted(list: ChatList, groupId: string, muted: boolean): ChatList {
  const chats = list.chats.map((c) => (c.groupId === groupId ? { ...c, muted } : c));
  return { ...list, chats, unreadTotal: chats.reduce((s, c) => s + (c.muted ? 0 : c.unread), 0) };
}

/** What a failed PUT /api/group-chat/mute tells the member (the toggle rolls back either way). */
export type MuteFailure = 'unavailable' | 'off' | 'failed';
export function muteFailure(status: number): MuteFailure {
  if (status === 503) return 'unavailable'; // migration 370 not pasted yet
  if (status === 404) return 'off'; // native_chat_mute is off for this member
  return 'failed';
}

/** "14:05" today, "אתמול"-free short date otherwise — Israel time, like the rest of the app. */
export function lastAtLabel(iso: string | null, now: Date = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const day = (x: Date) => x.toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
  if (day(d) === day(now)) {
    return d.toLocaleTimeString('he-IL', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hour12: false });
  }
  return d.toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'numeric' });
}

/** The few fields of a Stream message the thread reads. */
export interface StreamMessageLike extends ReactionFieldsLike {
  id: string;
  text?: string | null;
  type?: string;
  parent_id?: string | null;
  created_at?: string | Date | null;
  deleted_at?: string | Date | null;
  user?: { id?: string; name?: string | null } | null;
  attachments?: unknown[];
}

export interface ThreadLine {
  id: string;
  text: string;
  authorId: string | null;
  authorName: string;
  at: string | null;
  mine: boolean;
  /** A line about the chat ("X joined the pack"), not somebody's words. */
  system?: true;
  attachments: unknown[];
  /** Task 304: the emoji chips under the bubble (empty when nobody reacted). */
  reactions: ReactionChip[];
}

/** Top-level, not deleted, oldest first — the thread as a member reads it. */
export function threadLines(messages: readonly StreamMessageLike[], viewerId: string | null): ThreadLine[] {
  return messages
    .filter((m) => m && m.id && m.type !== 'deleted' && !m.deleted_at && !m.parent_id)
    .map((m) => ({
      id: m.id,
      text: m.text ?? '',
      authorId: m.user?.id ?? null,
      authorName: (m.user?.name ?? '').split(' · ')[0],
      at: m.created_at ? new Date(m.created_at).toISOString() : null,
      mine: m.type !== 'system' && !!viewerId && m.user?.id === viewerId,
      ...(m.type === 'system' ? { system: true as const } : {}),
      attachments: Array.isArray(m.attachments) ? m.attachments : [],
      reactions: reactionChips(m),
    }))
    .sort((a, b) => (a.at && b.at ? Date.parse(a.at) - Date.parse(b.at) : 0));
}

/** A client id for the send, so a double tap or a retry lands once (the route dedupes on it). */
export function clientMessageId(rand: () => string = () => crypto.randomUUID()): string {
  return `web-${rand()}`.slice(0, 64);
}

/**
 * Who the chat's @-autocomplete offers (task 249): the room's members as Stream knows them, the
 * name without the " · role" suffix the token mint adds, never the AI coach or a nameless user.
 */
export function roomCandidates(
  members: Record<string, { user?: { id?: string; name?: string | null; image?: string | null } | null } | undefined> | null | undefined,
): Array<{ id: string; name: string; avatarUrl: string | null }> {
  return Object.values(members ?? {}).flatMap((m) => {
    const u = m?.user;
    const name = (u?.name ?? '').split(' · ')[0].trim();
    if (!u?.id || !name || u.id === 'aicoach') return [];
    return [{ id: u.id, name, avatarUrl: typeof u.image === 'string' ? u.image : null }];
  }).sort((a, b) => a.name.localeCompare(b.name, 'he'));
}
