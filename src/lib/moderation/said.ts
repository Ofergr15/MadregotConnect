import type { SupabaseClient } from '@supabase/supabase-js';
import type { StreamChat } from 'stream-chat';
import { academyChannelId } from '@/lib/academy/thread';
import { ERASED_MESSAGE } from '@/lib/chat/erased';
import { packChannelId } from '@/lib/packs/server';
import { CHANNEL_TYPE } from '@/lib/stream/constants';

// What was said, kept with a report of a chat message (`chat_reports_in_list`), so that the staff read it in the review list.
//
// The server takes the words from the message itself. Only when it cannot does it keep what the reporter's phone sent, marked as such.
// Kept in `app_settings` and not on the report: `content_reports.note` is the reporter's own note, and holds 500 characters.
// One row per report, `report_said:<author>:<report>:<reporter>`. It goes when the author's account is deleted, and when the
// report itself is gone (lib/account/stored-ids). Only the two staff lists of reports read it.

export interface Said { text: string; from: 'server' | 'phone'; photos: number }
export interface ReadSaid extends Said { author: string | null }

const TEXT_MAX = 4000;
const PHONE_MAX = 500;
const KEYS = 40;
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s);

export const saidKey = (author: string | null, reportId: string, reporter: string) =>
  `report_said:${(author ?? 'unknown').toLowerCase()}:${reportId.toLowerCase()}:${reporter.toLowerCase()}`;

/** The message was deleted or its words erased: they are not kept from anywhere else either. */
export interface GoneSaid { gone: true; author: string | null }
const goneOf = (author: unknown): GoneSaid => ({ gone: true, author: typeof author === 'string' ? author : null });

/** Words with nobody behind them are gone too: whoever wrote them deleted their account. */
const words = (raw: unknown, author: unknown, photos = 0): ReadSaid | GoneSaid => {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (text === ERASED_MESSAGE || typeof author !== 'string' || !author) return goneOf(author);
  return { text: cut(text, TEXT_MAX), from: 'server', photos, author };
};

/**
 * The words and their author, from our own row or from Stream. Null = not read. A report names a message by an id that the
 * phone sent, so only a message of the kind it says is read: never one of a private academy thread, and a shared workout or a private message only for
 * whoever it was sent to ('not theirs' = somebody else: nothing about it is kept, the phone's words neither).
 */
export async function readSaid(db: SupabaseClient, stream: () => StreamChat, type: string, id: string, reporter: string): Promise<ReadSaid | GoneSaid | 'not theirs' | null> {
  try {
    if (type === 'meetup_message') {
      const { data, error } = await db.from('run_meetup_messages').select('athlete_id, body').eq('id', id).maybeSingle();
      const row = data as { athlete_id: string | null; body: string | null } | null;
      if (error) return null;
      return row ? words(row.body, row.athlete_id) : goneOf(null);
    }
    if (type === 'workout_share') {
      const { data, error } = await db.from('workout_shares').select('from_athlete, to_athlete, message').eq('id', id).maybeSingle();
      const row = data as { from_athlete: string | null; to_athlete: string | null; message: string | null } | null;
      if (error) return null;
      if (row && row.to_athlete !== reporter) return 'not theirs';
      return row ? words(row.message, row.from_athlete) : goneOf(null);
    }
    if (type === 'member_message') {
      const { data, error } = await db.from('member_messages').select('sender_id, recipient_id, body, held').eq('id', id).maybeSingle();
      const row = data as { sender_id: string | null; recipient_id: string | null; body: string | null; held: boolean } | null;
      if (error) return null;
      if (row && (row.recipient_id !== reporter || row.held)) return 'not theirs';
      return row ? words(row.body, row.sender_id) : goneOf(null);
    }
    if (type === 'group_chat_message') {
      const { message } = await stream().getMessage(id);
      if (!message?.cid?.startsWith(`${CHANNEL_TYPE}:${packChannelId('')}`)) return null;
      if (message.type === 'deleted' || message.deleted_at) return goneOf(message.user?.id);
      return words(message.text, message.user?.id, message.attachments?.length ?? 0);
    }
  } catch (err) {
    if (type === 'group_chat_message' && (err as { code?: unknown } | null)?.code === 16) return goneOf(null); // Stream: no such message
  }
  return null;
}

/** Who wrote this message of a private academy thread. The words are not taken. Null = not read, or not such a message. */
export async function academyAuthor(stream: () => StreamChat, id: string): Promise<string | null> {
  try {
    const { message } = await stream().getMessage(id);
    const room = message?.cid ?? '';
    return room.startsWith(`${CHANNEL_TYPE}:${academyChannelId('')}`) && !room.startsWith(`${CHANNEL_TYPE}:${packChannelId('')}`) ? message.user?.id ?? null : null;
  } catch { return null; }
}

/** What the reporter's phone says was written there. Null = it did not send any. */
export function phoneSaid(body: unknown): Said | null {
  const raw = (body as { excerpt?: unknown } | null)?.excerpt;
  const text = typeof raw === 'string' ? raw.trim() : '';
  return text ? { text: cut(text, PHONE_MAX), from: 'phone', photos: 0 } : null;
}

/** False = not kept. */
export async function keepSaid(db: SupabaseClient, key: string, { text, from, photos }: Said): Promise<boolean> {
  try {
    const { error } = await db.from('app_settings').upsert({ key, value: JSON.stringify({ text, from, photos }), updated_at: new Date().toISOString() }, { onConflict: 'key' });
    return !error;
  } catch { return false; }
}

/** The report was not saved after all. */
export async function dropSaid(db: SupabaseClient, key: string): Promise<void> {
  try { await db.from('app_settings').delete().eq('key', key); } catch { /* a row nobody reads: it goes with its author */ }
}

const parse = (value: string | null): Said | null => {
  try {
    const v = JSON.parse(value ?? '') as Partial<Said> | null;
    return typeof v?.text === 'string' && (v.from === 'server' || v.from === 'phone') ? { text: v.text, from: v.from, photos: Number(v.photos) || 0 } : null;
  } catch { return null; }
};

type WithSaid<T> = T & { said?: Said | null; saidNotRead?: true; saidAdminOnly?: true };
/** Written by one person to another, not to a group: an admin reads the words, other staff read that there is a report. */
const ADMIN_WORDS: readonly string[] = ['workout_share', 'member_message'];
interface Report { id: string; target_type: string; reporter_athlete_id: string | null; author_athlete_id?: string | null }

/**
 * `said` on the reports that keep words. Every other report comes back as it was. Asked with the rows as they are in the table, before
 * the reporter is taken out of any. `said: null` = nothing is kept (deleted before the report, or erased with its author); `saidNotRead` = try
 * again; `saidAdminOnly` = the words are not in this answer, because the caller is not an admin.
 */
export async function withSaid<T extends Report>(db: SupabaseClient, rows: T[], types: readonly string[], admin: boolean): Promise<WithSaid<T>[]> {
  const keyOf = new Map(rows.filter((r) => types.includes(r.target_type) && (admin || !ADMIN_WORDS.includes(r.target_type)) && r.reporter_athlete_id)
    .map((r) => [r.id, saidKey(r.author_athlete_id ?? null, r.id, r.reporter_athlete_id as string)]));
  const keys = [...keyOf.values()];
  const found = new Map<string, Said | null>();
  let failed = false;
  for (let i = 0; i < keys.length; i += KEYS) {
    try {
      const { data, error } = await db.from('app_settings').select('key, value').in('key', keys.slice(i, i + KEYS));
      if (error) throw error;
      for (const s of (data ?? []) as Array<{ key: string; value: string | null }>) found.set(s.key, parse(s.value));
    } catch { failed = true; }
  }
  return rows.map((r) => {
    const key = keyOf.get(r.id);
    if (!key) return (!admin && ADMIN_WORDS.includes(r.target_type) ? { ...r, saidAdminOnly: true } : r) as WithSaid<T>;
    const said = found.get(key) ?? null;
    return { ...r, said, ...(!said && failed ? { saidNotRead: true } : {}) } as WithSaid<T>;
  });
}
