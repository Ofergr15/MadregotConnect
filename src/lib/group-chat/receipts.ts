// Web group chat receipts (chat_receipts_web): the pure half of the WhatsApp-style ticks, the
// "who read" sheet and the read avatars, all derived from Stream's channel state (`channel.state.read`
// and `channel.state.members`). No network, no React. Pinned by groupChatReceipts.test.ts.
//
// The rule (WhatsApp's, for groups), only ever on the viewer's own messages:
//   ✓            sent       Stream has the message (the thread only shows what Stream acked).
//   ✓✓ grey      delivered  EVERY other member has it (Stream `last_delivered_at`, or they read it).
//   ✓✓ blue      read       EVERY other member has read it (Stream `last_read`).
// "Other members" = the room's members as Stream knows them, minus the viewer, minus the AI coach,
// minus anyone who joined after the message was sent (they were not there to receive it).
//
// Delivery needs Stream's delivery events (stream-chat >= 9.20 reports them; the app's channel
// config `delivery_events` must be on). Without them `last_delivered_at` never arrives and a read
// still counts as delivered, so the ticks fall back to ✓ / blue ✓✓ on their own.

import { AI_USER_ID } from '@/lib/stream/constants';

export type ReceiptState = 'sent' | 'delivered' | 'read';

type When = string | Date | null | undefined;

/** One row of `channel.state.read` (the SDK keys it by user id). */
export interface ReadEntryLike {
  user?: { id?: string; name?: string | null; image?: string | null } | null;
  last_read?: When;
  last_read_message_id?: string | null;
  last_delivered_at?: When;
  last_delivered_message_id?: string | null;
}
export type ReadMapLike = Record<string, ReadEntryLike | undefined>;

/** One row of `channel.state.members`. */
export interface MemberLike {
  user_id?: string;
  user?: { id?: string; name?: string | null; image?: string | null } | null;
  created_at?: When;
}
export type MemberMapLike = Record<string, MemberLike | undefined>;

export interface ReceiptContext {
  viewerId: string | null;
  members: MemberMapLike | null | undefined;
  read: ReadMapLike | null | undefined;
}

/** The few fields of a thread line receipts need (ThreadLine has them all). */
export interface ReceiptLine { id: string; at: string | null; mine: boolean; authorId?: string | null }

export interface Person { id: string; name: string; avatarUrl: string | null }

/** At most this many read avatars under a message; the rest become "+N". */
export const READ_AVATARS_MAX = 3;

function ms(v: When): number | null {
  if (v == null) return null;
  const t = v instanceof Date ? v.getTime() : Date.parse(v);
  return Number.isNaN(t) ? null : t;
}

function iso(v: When): string | null {
  const t = ms(v);
  return t == null ? null : new Date(t).toISOString();
}

const cleanName = (n: string | null | undefined) => (n ?? '').split(' · ')[0].trim();

/** Everyone in the room but the viewer and the AI coach, with when they joined. */
function others(ctx: ReceiptContext): Array<Person & { joinedAt: number | null }> {
  const seen = new Map<string, Person & { joinedAt: number | null }>();
  for (const [key, m] of Object.entries(ctx.members ?? {})) {
    const id = m?.user?.id ?? m?.user_id ?? key;
    if (!id || id === ctx.viewerId || id === AI_USER_ID) continue;
    const readUser = ctx.read?.[id]?.user;
    seen.set(id, {
      id,
      name: cleanName(m?.user?.name ?? readUser?.name) || id,
      avatarUrl: (typeof m?.user?.image === 'string' ? m.user.image : null) ?? (typeof readUser?.image === 'string' ? readUser.image : null),
      joinedAt: ms(m?.created_at),
    });
  }
  // No member list (a query that left it out): the read map is the room.
  if (!seen.size) {
    for (const [key, r] of Object.entries(ctx.read ?? {})) {
      const id = r?.user?.id ?? key;
      if (!id || id === ctx.viewerId || id === AI_USER_ID) continue;
      seen.set(id, { id, name: cleanName(r?.user?.name) || id, avatarUrl: typeof r?.user?.image === 'string' ? r.user.image : null, joinedAt: null });
    }
  }
  return [...seen.values()];
}

/** Who should receive this message: the others who were already in the room when it was sent. */
function recipientsOf(line: ReceiptLine, ctx: ReceiptContext) {
  const at = ms(line.at);
  return others(ctx).filter((p) => p.id !== line.authorId && (at == null || p.joinedAt == null || p.joinedAt <= at));
}

/** Where one member stands on one message. A read is always also a delivery. */
export function progressOf(line: ReceiptLine, entry: ReadEntryLike | undefined): {
  read: boolean; readAt: string | null; delivered: boolean; deliveredAt: string | null;
} {
  const at = ms(line.at);
  const lastRead = ms(entry?.last_read);
  const lastDelivered = ms(entry?.last_delivered_at);
  const read = !!entry && (entry.last_read_message_id === line.id || (at != null && lastRead != null && lastRead >= at));
  const deliveredOwn = !!entry && (entry.last_delivered_message_id === line.id || (at != null && lastDelivered != null && lastDelivered >= at));
  return {
    read,
    readAt: read ? iso(entry?.last_read) : null,
    delivered: read || deliveredOwn,
    deliveredAt: deliveredOwn ? iso(entry?.last_delivered_at) : read ? iso(entry?.last_read) : null,
  };
}

/** ✓ / grey ✓✓ / blue ✓✓ for one of the viewer's messages; null for anyone else's. */
export function receiptOf(line: ReceiptLine, ctx: ReceiptContext): ReceiptState | null {
  if (!line.mine) return null;
  const to = recipientsOf(line, ctx);
  if (!to.length) return 'sent'; // nobody else in the room yet
  const ps = to.map((p) => progressOf(line, ctx.read?.[p.id]));
  if (ps.every((p) => p.read)) return 'read';
  if (ps.every((p) => p.delivered)) return 'delivered';
  return 'sent';
}

/** The receipt of every one of the viewer's messages, by message id. */
export function receiptStates(lines: readonly ReceiptLine[], ctx: ReceiptContext): Map<string, ReceiptState> {
  const out = new Map<string, ReceiptState>();
  for (const l of lines) {
    const r = receiptOf(l, ctx);
    if (r) out.set(l.id, r);
  }
  return out;
}

export interface WhoRead {
  /** Read it, latest reader first. `at` is their last read (Stream keeps one per member, not per message). */
  read: Array<Person & { at: string | null }>;
  /** Have it, not read yet. `at` is null when Stream gave no delivery time. */
  delivered: Array<Person & { at: string | null }>;
  /** Neither yet. */
  waiting: Person[];
}

/** The "who read" sheet for one message. */
export function whoRead(line: ReceiptLine, ctx: ReceiptContext): WhoRead {
  const out: WhoRead = { read: [], delivered: [], waiting: [] };
  for (const p of recipientsOf(line, ctx)) {
    const person: Person = { id: p.id, name: p.name, avatarUrl: p.avatarUrl };
    const pr = progressOf(line, ctx.read?.[p.id]);
    if (pr.read) out.read.push({ ...person, at: pr.readAt });
    else if (pr.delivered) out.delivered.push({ ...person, at: pr.deliveredAt });
    else out.waiting.push(person);
  }
  const byTimeDesc = (a: { at: string | null; name: string }, b: { at: string | null; name: string }) =>
    (ms(b.at) ?? 0) - (ms(a.at) ?? 0) || a.name.localeCompare(b.name, 'he');
  out.read.sort(byTimeDesc);
  out.delivered.sort(byTimeDesc);
  out.waiting.sort((a, b) => a.name.localeCompare(b.name, 'he'));
  return out;
}

export interface ReadAvatars { shown: Person[]; extra: number; all: Person[] }

/**
 * The read avatars: each other member sits under the LATEST message they have read (their last-read
 * position), so a member appears once in the whole thread. At most READ_AVATARS_MAX per message, the
 * rest as "+N". A member who has read nothing in the loaded thread is not drawn.
 */
export function readAvatars(lines: readonly ReceiptLine[], ctx: ReceiptContext): Map<string, ReadAvatars> {
  const byLine = new Map<string, Person[]>();
  for (const p of others(ctx)) {
    const entry = ctx.read?.[p.id];
    if (!entry) continue;
    let at: string | null = null;
    for (let i = lines.length - 1; i >= 0; i--) {
      if (progressOf(lines[i], entry).read) { at = lines[i].id; break; }
    }
    if (!at) continue;
    const list = byLine.get(at) ?? [];
    list.push({ id: p.id, name: p.name, avatarUrl: p.avatarUrl });
    byLine.set(at, list);
  }
  const out = new Map<string, ReadAvatars>();
  for (const [id, all] of byLine) {
    all.sort((a, b) => a.name.localeCompare(b.name, 'he'));
    out.set(id, { all, shown: all.slice(0, READ_AVATARS_MAX), extra: Math.max(0, all.length - READ_AVATARS_MAX) });
  }
  return out;
}

/** A copy of the SDK's read + member maps: the SDK mutates them in place, React needs a new object. */
export function snapshotReceipts(state: { read?: unknown; members?: unknown } | null | undefined): { read: ReadMapLike; members: MemberMapLike } {
  const copy = <T,>(m: unknown): Record<string, T> =>
    Object.fromEntries(Object.entries((m ?? {}) as Record<string, T | undefined>).flatMap(([k, v]) => (v ? [[k, { ...v } as T]] : [])));
  return { read: copy<ReadEntryLike>(state?.read), members: copy<MemberLike>(state?.members) };
}

/** What our server says about a small chat (lib/chat-receipts.ts, `receipts` of POST /api/group-chat). None = one tick. */
export interface ReceiptFacts { people: string[]; adults: boolean; off: string[] }

/** The largest chat with more than one tick, everybody counted (SMALL_CHAT of lib/chat-receipts.ts, a server file). */
export const SMALL_ROOM = 8;

/**
 * The app's rule (ChatTicks.swift): what may be drawn. null = one tick and nobody's name: no facts, more than 8, or
 * somebody in the chat the facts don't cover. Otherwise the same state without the readings that are not shown: nobody's
 * for a viewer who turned it off, and never those of who turned it off. A delivery stays; a reading is not turned into one.
 */
export function allowedReceipts<S extends { read: ReadMapLike; members: MemberMapLike }>(state: S, facts: ReceiptFacts | null | undefined, viewerId: string | null): S | null {
  if (!facts?.adults || !viewerId || !Object.keys(state.members).length) return null;
  const room = new Set([viewerId, ...Object.keys(state.members), ...Object.keys(state.read)]);
  room.delete(AI_USER_ID);
  if (room.size < 2 || room.size > SMALL_ROOM || [...room].some((id) => !facts.people.includes(id))) return null;
  const hides = (id: string) => facts.off.includes(viewerId) || facts.off.includes(id);
  const read = Object.fromEntries(Object.entries(state.read).map(([id, r]) =>
    [id, r && id !== viewerId && hides(id) ? { ...r, last_read: null, last_read_message_id: null } : r]));
  return { ...state, read };
}

/** Stream reported a delivery for someone in this room (delivery events are on for the app). */
export function deliveryReported(read: ReadMapLike | null | undefined): boolean {
  return Object.values(read ?? {}).some((r) => !!r && (r.last_delivered_at != null || !!r.last_delivered_message_id));
}

/** The Stream events that move a receipt (reads, deliveries, the room changing). */
export const RECEIPT_EVENTS = ['message.read', 'notification.mark_read', 'message.delivered', 'member.added', 'member.removed', 'member.updated'] as const;
