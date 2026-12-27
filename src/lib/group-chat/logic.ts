// Group chat (b26): one chat per `groups` row — a club group 1/2/3 and an academy pack are the same
// table, so the group is the parameter and nothing here knows which kind it is. Pure rules only;
// the Stream and DB reads live in ./server.ts.

import { hasRole } from '@/lib/auth/roles';

/** A message longer than this is a document, not a message. Same cap as the academy thread. */
export const GROUP_CHAT_TEXT_MAX = 2000;

/** Client-chosen message id, so an outbox resend lands once. Stream allows [A-Za-z0-9_-]. */
const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/;

export function cleanText(raw: unknown): string | null {
  const t = String(raw ?? '').trim();
  if (!t || t.length > GROUP_CHAT_TEXT_MAX) return null;
  return t;
}

export function cleanClientId(raw: unknown): string | null {
  return typeof raw === 'string' && CLIENT_ID.test(raw) ? raw : null;
}

/**
 * Everyone in the room hears a new message except its author. Staff are members too (the
 * coaches and the manager seat), and they are not filtered here: chat goes out under the
 * `teammates` category, which is already default-off for staff (STAFF_QUIET_CATEGORIES), so a
 * coach who wants the pings turns it on and one who doesn't never gets the firehose.
 */
export function pushRecipients(members: readonly string[], authorId: string): string[] {
  return [...new Set(members)].filter((id) => id && id !== authorId);
}

export interface ChatActor { athleteId: string | null; isStaff: boolean; isSuperUser: boolean; role?: string | null; roles?: string[] | null }

/** Only the author rewrites their own words — an admin moderating removes, never puts words in someone's mouth. */
export function mayEdit(actor: ChatActor, authorId: string | null | undefined): boolean {
  return !!actor.athleteId && actor.athleteId === authorId;
}

/** Who removes somebody else's words: an admin or the super user (the rule of lib/auth/require-admin), not every coach. */
export function mayModerate(actor: ChatActor): boolean {
  return actor.isSuperUser || hasRole(actor, 'admin');
}

/** The author, or an admin (the WhatsApp group admin's "delete for everyone"). */
export function mayDelete(actor: ChatActor, authorId: string | null | undefined): boolean {
  return mayEdit(actor, authorId) || mayModerate(actor);
}

/**
 * May this caller sit in this group's chat: only if the room's roster holds them. No bypass for
 * staff or super users (owner, 15.12: "like WhatsApp — you see only groups you are in").
 * The list (visibleGroupIds) uses this same rule.
 */
export function mayEnter(actor: ChatActor, members: readonly string[] | null): boolean {
  if (!members) return false;
  return !!actor.athleteId && members.includes(actor.athleteId);
}

/** Skip the heavy membership sync on a repeat open of the same chat within this window. */
export const GROUP_CHAT_SYNC_TTL_MS = 5 * 60 * 1000;

/**
 * In-memory (per server instance) "this chat was synced recently" memo. Best-effort only. One entry per chat: the people
 * (`who`) of its last sync, so somebody who goes out and comes back is a change both times.
 */
export function createSyncMemo(ttlMs = GROUP_CHAT_SYNC_TTL_MS, now: () => number = Date.now) {
  const last = new Map<string, { who: string; at: number }>();
  return {
    fresh: (chat: string, who = '') => { const l = last.get(chat); return !!l && l.who === who && now() - l.at < ttlMs; },
    mark: (chat: string, who = '') => { last.set(chat, { who, at: now() }); },
    forget: (chat: string) => { last.delete(chat); },
    clear: () => last.clear(),
  };
}

/** The pack chats' memo: marked by an open of the chat, forgotten by any sync that took people out or could not. */
export const recentlySynced = createSyncMemo();

/**
 * The roster can't say whether they are in it: it was not read (undefined), or only in part and they are not in the
 * part that was. Null is a group that does not exist, and a full roster without them is a no.
 */
export function rosterUnsure(roster: { ids: readonly string[]; complete: boolean } | null | undefined, athleteId: string): boolean {
  return roster === undefined || (!!roster && !roster.complete && !roster.ids.includes(athleteId));
}

/** Which group chats a caller's list shows: exactly the ones whose roster holds them (mayEnter), for every role. */
export function visibleGroupIds(
  actor: ChatActor,
  allGroupIds: readonly string[],
  rosters: ReadonlyMap<string, readonly string[] | null>,
): string[] {
  return allGroupIds.filter((id) => mayEnter(actor, rosters.get(id) ?? null));
}

export interface ChatRow {
  /** b27: the caller muted this chat (migration 370; false while it's unapplied). */
  muted?: boolean;
  groupId: string;
  name: string;
  channelId: string;
  lastText: string | null;
  lastAuthorId: string | null;
  lastAuthorName: string | null;
  lastAt: string | null;
  unread: number;
  /** Your own last message was read by someone else (the list's ✓✓). Null when the last isn't yours. */
  lastReadByOthers: boolean | null;
  /** The group's roster was not read; the chat is here by the caller's own rows (ownGroups). */
  degraded?: true;
}

/** Newest conversation first; never-used chats last, by name. */
export function sortRows(rows: ChatRow[]): ChatRow[] {
  return [...rows].sort((a, b) => {
    if (a.lastAt && b.lastAt) return Date.parse(b.lastAt) - Date.parse(a.lastAt);
    if (a.lastAt) return -1;
    if (b.lastAt) return 1;
    return a.name.localeCompare(b.name, 'he');
  });
}

/** Push banner tag: one per group, so a burst replaces one banner instead of stacking. */
export const groupChatTag = (groupId: string) => `group-chat-${groupId}`;
/** Where the push lands: the native app and the PWA both route /chat/<groupId>. */
export const groupChatUrl = (groupId: string) => `/chat/${encodeURIComponent(groupId)}`;

/** What Stream returns per channel that the unread count needs (task 87). */
export interface UnreadChannel {
  id?: string;
  state: { read?: Record<string, { unread_messages?: number } | undefined> };
  countUnread?: () => number;
}

/**
 * Unread per group for one member, from ONE Stream query's channels. Prefers the server's own
 * per-user counter (`read[uid].unread_messages`, present even with message_limit 0) and falls
 * back to counting loaded messages. Groups Stream didn't return (no channel yet) are 0.
 */
export function unreadByGroup(
  channels: UnreadChannel[], groupOfChannel: Map<string, string>, userId: string,
): { byGroup: Record<string, number>; total: number } {
  const byGroup: Record<string, number> = Object.fromEntries([...groupOfChannel.values()].map((g) => [g, 0]));
  for (const ch of channels) {
    const gid = ch.id ? groupOfChannel.get(ch.id) : undefined;
    if (!gid) continue;
    let n = ch.state.read?.[userId]?.unread_messages;
    if (typeof n !== 'number') { try { n = ch.countUnread?.() ?? 0; } catch { n = 0; } }
    byGroup[gid] = Math.max(0, Math.floor(n || 0));
  }
  return { byGroup, total: Object.values(byGroup).reduce((s, v) => s + v, 0) };
}

/**
 * @mentions — the composer writes `@[Name](athleteId)`. Only ids of members of THIS group count: a mention of someone
 * outside the chat (a pasted id, another pack) never pushes them — they can't open the chat it points at.
 */
const MENTION_RE = /@\[([^\]\n]{1,80})\]\(([A-Za-z0-9_-]{1,64})\)/g;

export function mentionedIds(text: string, members: readonly string[]): string[] {
  const inGroup = new Set(members);
  const out: string[] = [];
  for (const m of text.matchAll(MENTION_RE)) {
    const id = m[2];
    if (inGroup.has(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

/** The text people read in a push: `@[Name](id)` → `@Name`. */
export function mentionDisplayText(text: string): string {
  return text.replace(MENTION_RE, (_all, name: string) => `@${name}`);
}

/**
 * Who gets which push for one message: a mentioned member gets the mention push, every other member the usual
 * message push, the author nobody, and a member who muted the chat nothing at all (a mute is a mute, a mention included).
 */
export function routeGroupPush(
  members: readonly string[], authorId: string, muted: ReadonlySet<string>, mentioned: readonly string[],
): { mention: string[]; message: string[] } {
  const recipients = pushRecipients(members, authorId).filter((id) => !muted.has(id));
  const tagged = new Set(mentioned);
  return { mention: recipients.filter((id) => tagged.has(id)), message: recipients.filter((id) => !tagged.has(id)) };
}
