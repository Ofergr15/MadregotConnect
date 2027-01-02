import type { SupabaseClient } from '@supabase/supabase-js';
import type { StreamChat } from 'stream-chat';
import { ERASED_MESSAGE } from '@/lib/chat/erased';
import { FORMER_MEMBER } from '@/lib/account/leftovers';
import { CHAT_PHOTO_BUCKET, photosOf } from '@/lib/group-chat/photos';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { CHANNEL_TYPE } from '@/lib/stream/constants';
import { isMissingChatUser } from '@/lib/stream/unread';

// ═════════════════════════════════════════════════════════════════════════════
// The chat messages of a deleted member (App Store guideline 5.1.1(v)).
//
// The words go and "הודעה נמחקה" stays in their place, so other people's conversations still
// read. It covers every chat: Stream (pack chat, run chat, academy threads), the run-together
// chat, the message on a shared workout, the private messages between members, the personal AI chat, and the staff-only log of
// edited / deleted pack messages, which keeps the old words.
//
// Only the person's own rows: ours are read and written by their athlete id, and a Stream
// message is touched only when Stream itself says they are its author. A quote of theirs in
// somebody else's message is Stream's live copy of the original, so it goes too; words other
// people typed about them are not theirs and stay.
//
// First everything is counted and the count is logged; only then is anything written, in
// batches: Stream first (the part that can fail; at its end the person is taken out of every chat), then our own tables. Two kinds of trouble:
//   failed: time ran out, or a service is down. The caller stops, and running it again carries on.
//   left:   this one thing is refused, and would be tomorrow too. The rest is finished and the ids are
//           handed back for the staff: one bad message must not keep a person from leaving.
// A search or a table that cannot be read at all is always `failed`: nobody knows what is in it.
// Both lists hold fixed labels and ids only (the staff see them); what the service said is in the log.
// A run after a finished one finds nothing. There is no undo.
// NOT here: reports and feedback to the coaches (pain, workout feedback). The app says they stay, without the name.
// ═════════════════════════════════════════════════════════════════════════════

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DB_BATCH = 200;
const STREAM_PAGE = 100;
/** Messages changed at the same time; each one is two calls. */
const STREAM_PARALLEL = 8;
const MAX_PAGES = 200;
/**
 * Stream searches at most 500 channels at once and does not say when there were more, and every run chat is a channel.
 * So all channels are listed first, and searched in groups. 100, not 500: the search is a GET, so the ids are in its address.
 */
const SEARCH_CHANNELS = 100;
const SEARCH_PARALLEL = 5;
/** Stream's own limits for listing channels: 30 at once, and an offset up to 1000. */
const LIST_PAGE = 30;
const LIST_MAX_OFFSET = 1000;
/**
 * A request has to answer within 60 s, with the rest of the deletion after this (self-delete.ts OUTSIDE_MS). Reading counts too, and
 * gets half at most (the list of channels a third), so that every run also erases. What is left is reported as failed, and the next
 * call carries on from there. A list that needs more than its third gets the rest of the run, and what was listed is kept
 * (`channelsKey`): the next call goes on after it, however many channels the club has.
 */
const BUDGET_MS = 20_000;
/** More messages than this failing at once is a service in trouble, not a few bad messages. */
const MAX_ODD = 10;

type Text = Record<string, string | null> & { id: string };
interface Source {
  table: string;
  author: string;
  columns: string[];
  /** null = the column is emptied; the default keeps a visible "message deleted". */
  to: string | null;
  /** Rows the app wrote by itself under the person's id. */
  skip?: { column: string; value: string };
}

export const CHAT_ROWS: readonly Source[] = [
  // `kind = system` is "the hour changed: 18:00 ← 19:00", written by the app.
  { table: 'run_meetup_messages', author: 'athlete_id', columns: ['body'], to: ERASED_MESSAGE, skip: { column: 'kind', value: 'system' } },
  { table: 'workout_shares', author: 'from_athlete', columns: ['message'], to: ERASED_MESSAGE },
  { table: 'member_messages', author: 'sender_id', columns: ['body'], to: ERASED_MESSAGE },
  { table: 'ai_coach_messages', author: 'athlete_id', columns: ['content'], to: ERASED_MESSAGE },
  { table: 'group_chat_message_audit', author: 'author_athlete_id', columns: ['old_text', 'new_text'], to: null },
];

export interface ChatEraseReport {
  /** Messages that still held words, per place. */
  found: Record<string, number>;
  erased: number;
  /** Chats the person was taken out of. */
  leftChats?: number;
  /** Worth trying again: out of time, or a service is down. */
  failed: string[];
  /** Refused for good. Ids only. */
  left: string[];
}

const missingTable = (e: { code?: string } | null) => !!e && (e.code === '42P01' || e.code === 'PGRST205');
const missingColumn = (e: { code?: string } | null) => !!e && (e.code === '42703' || e.code === 'PGRST204');
const statusOf = (e: unknown): number | null => {
  const x = e as { status?: unknown; statusCode?: unknown; response?: { status?: unknown } } | null;
  const n = Number(x?.status ?? x?.response?.status ?? x?.statusCode);
  return n > 0 ? n : null;
};
/** Would the same call be refused again? Not: no answer, 5xx, too many calls (429), or our own key (401). */
function lasting(e: unknown): boolean {
  const status = statusOf(e);
  if (status !== null) return status >= 400 && status < 500 && ![401, 408, 429].includes(status);
  return /^(22|23|42)[0-9A-Z]{3}$/.test(String((e as { code?: unknown } | null)?.code ?? ''));   // Postgres: bad data, a constraint, no permission
}
/** Too many calls, or our own key: never about one message. */
const busy = (e: unknown) => [401, 429].includes(statusOf(e) ?? 0);
/** For the lists: a number, never what the service wrote. */
const why = (e: unknown) => (statusOf(e) ? `status ${statusOf(e)}` : 'no answer');
const note = (athleteId: string, where: string, e: unknown) => console.error(`[chat-erase] ${athleteId} ${where}: ${why(e)}${codeOf(e).code ? `, ${codeOf(e).code}` : ''}`);
const some = (ids: string[]) => `${ids.slice(0, 20).join(', ')}${ids.length > 20 ? ', …' : ''}`;
const codeOf = (e: unknown) => ({ code: (e as { code?: string } | null)?.code });

/** The person's rows of one table that still hold words. */
async function rowsWithWords(db: SupabaseClient, s: Source, athleteId: string): Promise<Text[]> {
  const read = (cols: string[]) => fetchAllRows<Text>((from, to) => db.from(s.table).select(['id', ...cols].join(', '))
    .eq(s.author, athleteId).order('id').range(from, to) as never);
  let rows: Text[];
  try {
    rows = await read(s.skip ? [...s.columns, s.skip.column] : s.columns);
  } catch (err) {
    if (missingTable(codeOf(err))) return [];
    if (!missingColumn(codeOf(err)) || !s.skip) throw err;
    rows = await read(s.columns);
  }
  return rows.filter((r) => !(s.skip && r[s.skip.column] === s.skip.value)
    && s.columns.some((c) => r[c] != null && r[c] !== '' && r[c] !== s.to));
}

async function eraseRows(db: SupabaseClient, s: Source, athleteId: string, rows: Text[], until: number): Promise<{ erased: number; left: string[] }> {
  const left = new Set<string>();
  const write = (column: string, ids: string[]) => db.from(s.table).update({ [column]: s.to }).eq(s.author, athleteId).in('id', ids);
  for (const column of s.columns) {
    const ids = rows.filter((r) => r[column] != null && r[column] !== '' && r[column] !== s.to).map((r) => r.id);
    for (let i = 0; i < ids.length; i += DB_BATCH) {
      if (Date.now() > until) throw new Error('out of time');
      const batch = ids.slice(i, i + DB_BATCH);
      const { error } = await write(column, batch);
      if (error && !lasting(error)) throw error;
      // One bad row refuses its whole batch: one at a time, so that only it stays.
      for (const id of error ? batch : []) {
        if (Date.now() > until) throw new Error('out of time');
        const { error: e } = await write(column, [id]);
        if (e && !lasting(e)) throw e;
        if (e) left.add(id);
      }
    }
  }
  return { erased: rows.length - left.size, left: [...left] };
}

/** What Stream itself puts on a message. Everything else was added by an app (workout_date, academy_feedback, …) and can hold words. */
const STREAM_FIELDS = new Set(['id', 'cid', 'type', 'text', 'html', 'mml', 'attachments', 'user', 'user_id', 'created_at', 'updated_at', 'deleted_at',
  'message_text_updated_at', 'status', 'silent', 'shadowed', 'parent_id', 'show_in_channel', 'reply_count', 'deleted_reply_count', 'thread_participants',
  'quoted_message', 'quoted_message_id', 'pinned', 'pinned_at', 'pinned_by', 'pin_expires', 'poll', 'poll_id', 'command', 'command_info', 'args', 'i18n',
  'latest_reactions', 'own_reactions', 'reaction_counts', 'reaction_scores', 'reaction_groups', 'mentioned_users', 'mentioned_channel', 'mentioned_here',
  'mentioned_group_ids', 'mentioned_groups', 'mentioned_roles', 'moderation', 'moderation_details', 'before_message_send_failed', 'restricted_visibility',
  'channel', 'member', 'draft', 'reminder', 'shared_location', 'image_labels', 'deleted_for_me', 'error']);

interface StreamMessage { id: string; cid?: string; type?: string; deleted_at?: unknown; user?: { id?: string } | null; attachments?: unknown }

/** Not refused, only not reached. The message stays as it is, for the next run. */
class OutOfTime extends Error {}

/** Every channel made before `from`, and some of those made at that moment. */
interface Listed { from: string | null; cids: Set<string> }

/** `app_settings` key: the channels listed so far, for a deletion that needs more than one try. Channel ids only. Gone when it is done (chat-staff). */
export const channelsKey = (athleteId: string) => `account_delete_channels:${athleteId}`;

/** Nothing kept, or not readable: the list starts over. */
async function readListed(db: SupabaseClient, athleteId: string): Promise<Listed> {
  try {
    const { data } = await db.from('app_settings').select('value').eq('key', channelsKey(athleteId)).maybeSingle();
    const v = JSON.parse((data as { value?: string } | null)?.value ?? 'null') as { from?: unknown; cids?: unknown } | null;
    if (typeof v?.from === 'string' && Array.isArray(v.cids) && v.cids.every((c) => typeof c === 'string')) return { from: v.from, cids: new Set(v.cids as string[]) };
  } catch { /* from the start */ }
  return { from: null, cids: new Set() };
}

async function keepListed(db: SupabaseClient, athleteId: string, { from, cids }: Listed): Promise<void> {
  try {
    const { error } = await db.from('app_settings').upsert({ key: channelsKey(athleteId), value: JSON.stringify({ from, cids: [...cids] }), updated_at: new Date().toISOString() }, { onConflict: 'key' });
    if (error) note(athleteId, 'list of channels not kept', error);
  } catch (err) { note(athleteId, 'list of channels not kept', err); }
}

/**
 * Every channel there is, by cid. Throws unless the list was read to its end: a search in part of the channels would
 * pass for "nothing there". Each page starts at the creation time the last one ended with, not at an offset: that is
 * limited, and a channel deleted meanwhile would shift the rest. The offset is only for many made at the same moment.
 * `member`: only the ones this person is in. `known`: where an earlier run stopped; it grows here, also when this one throws.
 */
export async function listChannels(stream: StreamChat, until: number, member?: string, known: Listed = { from: null, cids: new Set() }): Promise<string[]> {
  const { cids } = known;
  let { from } = known;
  for (let offset = 0; ;) {
    if (Date.now() > until) throw new OutOfTime('channels: out of time');
    const page = await stream.queryChannelsRequest(
      { type: CHANNEL_TYPE, ...(member !== undefined ? { members: { $in: [member] } } : {}), ...(from ? { created_at: { $gte: from } } : {}) } as never, [{ created_at: 1 }],
      { limit: LIST_PAGE, offset, message_limit: 0, member_limit: 1, state: false, watch: false },
    );
    const before = cids.size;
    for (const { channel } of page) cids.add(channel.cid);
    if (cids.size > before) {
      const last = page[page.length - 1].channel.created_at as unknown;
      from = last instanceof Date ? last.toISOString() : typeof last === 'string' ? last : null;
      if (!from) throw new Error('a channel without a creation time');
      known.from = from;
      offset = 0;
    } else if (page.length < LIST_PAGE) return [...cids];
    else if ((offset += page.length) > LIST_MAX_OFFSET) throw new Error('too many channels made at the same moment');
  }
}

/** Channel filters that together cover these channels. */
const inGroups = (cids: string[]): object[] => Array.from({ length: Math.ceil(cids.length / SEARCH_CHANNELS) }, (_, i) => ({ cid: { $in: cids.slice(i * SEARCH_CHANNELS, (i + 1) * SEARCH_CHANNELS) } }));

/**
 * One search in each of these groups of channels, to its end. `time`: the clock ran out first. `unsure`: a full page
 * came without a way to the next one, or there were too many pages, so there may be more.
 */
async function searchAll(stream: StreamChat, where: object[], filter: object, until: number, each: (m: StreamMessage) => void): Promise<'all' | 'time' | 'unsure'> {
  let end: 'all' | 'unsure' = 'all';
  for (let i = 0; i < where.length; i += SEARCH_PARALLEL) {
    if (i && Date.now() > until) return 'time';
    const ends = await Promise.all(where.slice(i, i + SEARCH_PARALLEL).map(async (channels) => {
      let next: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        const res = await stream.search(channels as never, filter as never, { limit: STREAM_PAGE, sort: [{ created_at: 1 }], ...(next ? { next } : {}) });
        const results = (res.results ?? []) as unknown as Array<{ message: StreamMessage }>;
        for (const { message: m } of results) if (m) each(m);
        next = res.next || undefined;
        if (!next) return results.length < STREAM_PAGE ? 'all' : 'unsure';
        if (Date.now() > until) return 'time';
      }
      return 'unsure';
    }));
    if (ends.includes('time')) return 'time';
    if (ends.includes('unsure')) end = 'unsure';
  }
  return end;
}

/**
 * What Stream still holds by this author. Checked again here: the filter is Stream's, the promise is ours.
 * `more`: the time or the pages ran out first. What was read is still good to erase.
 */
async function streamMessages(stream: StreamChat, channels: string[], athleteId: string, until: number): Promise<{ messages: StreamMessage[]; more: false | 'time' | 'unsure' }> {
  const out = new Map<string, StreamMessage>();
  const end = await searchAll(stream, inGroups(channels), { 'user.id': { $eq: athleteId } }, until, (m) => {
    if (m.id && m.user?.id === athleteId && m.type !== 'deleted' && !m.deleted_at) out.set(m.id, m);
  });
  return { messages: [...out.values()], more: end === 'all' ? false : end };
}

/** Is the message itself gone already? Stream's search can lag behind an earlier run. */
async function alreadyDeleted(stream: StreamChat, id: string): Promise<boolean> {
  try {
    const m = (await stream.getMessage(id)).message as unknown as StreamMessage;
    return m.type === 'deleted' || !!m.deleted_at;
  } catch (err) {
    return statusOf(err) === 404;
  }
}

/** A photo that stayed because nobody could say whose it is. Not to be deleted by hand without looking. */
const unchecked = (label: string) => `${label} (owner not checked)`;

/** Files that other people's messages show, by key, and the messages of the member the same search brought. */
interface Shown { others: Set<string>; own: Set<string> }

/** null = it cannot be found out: the search may not have brought everything. Throws OutOfTime. */
async function filesShown(stream: StreamChat, where: object[], filter: object, keys: (attachments: unknown) => string[], athleteId: string, until: number): Promise<Shown | null> {
  const out: Shown = { others: new Set(), own: new Set() };
  const end = await searchAll(stream, where, filter, until, (m) => {
    if (m.user?.id === athleteId) out.own.add(m.id);
    else for (const k of keys(m.attachments)) out.others.add(k);
  });
  if (end === 'time') throw new OutOfTime();
  return end === 'all' ? out : null;
}

/** Every id in a text, however it is written: `%61` is `a`, also when the `%` is itself written `%25`. */
function idsIn(text: string): string[] {
  let plain = text;
  for (let before = ''; before !== plain;) { before = plain; plain = plain.replace(/%([0-7][0-9a-f])/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))); }
  return [...new Set((plain.toLowerCase().match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? []))];
}
/** Ids anywhere in a message's attachments: more than its files, which only makes us keep more. */
const idsShown = (attachments: unknown) => (attachments ? idsIn(JSON.stringify(attachments)) : []);

/**
 * The files of a message that are kept at Stream (sent from the web chat). A file is known by the id in its path; the
 * rest of the address changes with every read. No id = it cannot be compared, so it is never deleted. Any other address
 * (the club's own run pictures, a link) is not an upload.
 */
function uploadsOf(attachments: unknown): Array<{ url: string; path: string; ids: string[] }> {
  const out = new Map<string, { url: string; path: string; ids: string[] }>();
  for (const a of Array.isArray(attachments) ? attachments : []) {
    for (const field of ['image_url', 'asset_url', 'thumb_url']) {
      const url = (a as Record<string, unknown> | null)?.[field];
      if (typeof url !== 'string' || !URL.canParse(url)) continue;
      const u = new URL(url);
      if (u.protocol === 'https:' && u.hostname.endsWith('.stream-io-cdn.com')) out.set(u.pathname, { url, path: u.pathname, ids: idsIn(u.pathname) });
    }
  }
  return [...out.values()];
}

/**
 * One person's Stream messages. A message's attachments come from the phone, so a made-up message can name
 * somebody else's photo: a file is deleted only when no other author's message in that chat shows it, and when
 * that cannot be found out it stays, and is reported.
 */
class StreamEraser {
  private asked = new Map<string, Promise<Shown | null>>();
  /** Files that are still there although their message goes. Kept here, so that a later failure cannot lose them. */
  readonly photosLeft = new Set<string>();

  constructor(private db: SupabaseClient, private stream: StreamChat, private channels: string[], private athleteId: string, private photosUntil: number) {}

  /** Files already deleted in this run: asked again, Stream does not find them. */
  private uploadsGone = new Set<string>();

  /**
   * The files other people show. One search for all messages that need the same answer. null = it cannot be found out,
   * also when the search did not bring `m` itself: it shows a file, so a search that misses it can miss others.
   */
  private async others(m: StreamMessage, key: string, ask: () => Promise<Shown | null>, last: boolean): Promise<Set<string> | null> {
    let known = this.asked.get(key);
    if (!known) {
      known = ask();
      this.asked.set(key, known);
      // The clock only runs out once: the others get the same answer, without a new search.
      known.catch((err) => { if (!(err instanceof OutOfTime)) this.asked.delete(key); });
    }
    const shown = await known.catch((err) => { if (!(err instanceof OutOfTime) && (last || lasting(err))) { note(this.athleteId, 'photo search', err); return null; } throw err; });
    return shown?.own.has(m.id) ? shown.others : null;
  }

  /** The pack chat's photos, in our own bucket. Their path names the chat, so only that chat can show them. */
  private async removePhotos(m: StreamMessage, cid: string, groupId: string, last: boolean): Promise<void> {
    const photos = photosOf(m.attachments, groupId);
    if (!photos.length) return;
    const others = await this.others(m, cid, () => filesShown(this.stream, [{ cid }], { 'attachments.type': { $eq: 'group_photo' } },
      (a) => photosOf(a, groupId).map((p) => p.photo_id), this.athleteId, this.photosUntil), last);
    const theirs = others ? photos.filter((p) => !others.has(p.photo_id)) : photos;
    const labels = theirs.map((p) => `photo ${groupId}/${p.photo_id}`);
    if (!others) { labels.forEach((l) => this.photosLeft.add(unchecked(l))); return; }
    if (!theirs.length) return;
    const { error } = await this.db.storage.from(CHAT_PHOTO_BUCKET).remove(theirs.flatMap((p) => Object.values(p.paths)));
    if (error && !last && !lasting(error)) throw error;
    if (error) note(this.athleteId, labels.join(', '), error);
    labels.forEach((l) => { this.photosLeft.delete(unchecked(l)); if (error) this.photosLeft.add(l); else this.photosLeft.delete(l); });
  }

  /**
   * Files at Stream. An address does not say which chat, or whose, the file is, and it comes from the member's phone:
   * so it is deleted only when no other author shows it in ANY chat. That search goes over the whole club, and trying
   * again would take as long, so when it runs out of time the file stays and is named, and the message goes.
   */
  private async removeUploads(m: StreamMessage, cid: string, last: boolean): Promise<void> {
    const files = uploadsOf(m.attachments).filter((f) => !this.uploadsGone.has(f.path));
    if (!files.length) return;
    const stays = (f: { path: string; ids: string[] }, because: string) => {
      // The blank message no longer says which file it was, so the log does: by its id, and by its place only when it has none.
      console.error(`[chat-erase] ${this.athleteId} file left at Stream: ${f.ids[0] ?? f.path} of message ${m.id} (${because})`);
      this.photosLeft.add(`file ${f.ids[0] ?? 'without an id'} of message ${m.id} (${because})`);
    };
    let others: Set<string> | null = null;
    if (files.some((f) => f.ids.length)) {
      try {
        others = await this.others(m, 'every chat', () => filesShown(this.stream, inGroups(this.channels), { attachments: { $exists: true } }, idsShown, this.athleteId, this.photosUntil), last);
      } catch (err) { if (!(err instanceof OutOfTime)) throw err; }
    }
    const colon = cid.indexOf(':');
    const channel = this.stream.channel(cid.slice(0, colon), cid.slice(colon + 1));
    for (const f of files) {
      if (!others || !f.ids.length) { stays(f, 'owner not checked'); continue; }
      if (f.ids.some((id) => others.has(id))) continue;
      try {
        await (f.path.includes('/images/') ? channel.deleteImage(f.url) : channel.deleteFile(f.url));
        this.uploadsGone.add(f.path);
      } catch (err) {
        if (!last && !lasting(err)) throw err;
        note(this.athleteId, `file of message ${m.id}`, err);
        // Gone already, or the wrong chat, or an old link? Not known, so it is said.
        stays(f, statusOf(err) === 404 ? 'not found' : 'refused');
      }
    }
  }

  /** Empty the message. The fields apps added go too; if Stream does not accept that, at least the words do. */
  private async blank(m: StreamMessage): Promise<string | null> {
    const set = { text: ERASED_MESSAGE, attachments: [] };
    const added = Object.keys(m).filter((k) => !STREAM_FIELDS.has(k));
    try {
      await this.stream.partialUpdateMessage(m.id, { set, ...(added.length ? { unset: added } : {}) } as never, this.athleteId);
      return null;
    } catch (err) {
      if (!added.length || statusOf(err) !== 400) throw err;
      note(this.athleteId, `message ${m.id} added fields`, err);
      await this.stream.partialUpdateMessage(m.id, { set } as never, this.athleteId);
      return `message ${m.id} (added fields kept)`;
    }
  }

  /**
   * Photo files first (a blank message no longer says where they are), then the words, then the ordinary soft delete.
   * Returns what is wrong with a message that is gone from the chat all the same, or null.
   */
  async erase(m: StreamMessage, last = false): Promise<string | null> {
    const cid = m.cid ?? '';
    const groupId = /([0-9a-f]{8}-[0-9a-f-]{27})$/i.exec(cid)?.[1];
    if (groupId) await this.removePhotos(m, cid, groupId, last);
    await this.removeUploads(m, cid, last);
    let problem: string | null = null;
    try {
      problem = await this.blank(m);
    } catch (err) {
      if (await alreadyDeleted(this.stream, m.id)) return null;
      // Deleting hides the message, but then no later run finds it to take the words out. After a real no that is all
      // there is. After a timeout or a server error it is tried again, and the second time it is deleted as well: nobody
      // comes back for it, and everybody could go on reading it.
      if (!lasting(err) && (!last || busy(err))) throw err;
      note(this.athleteId, `message ${m.id} edit`, err);
      problem = `message ${m.id} (deleted, words still at Stream)`;
    }
    try {
      await this.stream.deleteMessage(m.id);
    } catch (err) {
      if (!(await alreadyDeleted(this.stream, m.id))) throw err;
    }
    return problem;
  }

  /**
   * Take the person out of every chat they are in. The chat, its other members and all messages stay. Only their own id is ever
   * passed. Returns the chats that refuse it for good; throws when it is worth trying again.
   */
  async leave(until: number): Promise<{ out: number; refused: string[] }> {
    let cids: string[];
    try { cids = await listChannels(this.stream, until, this.athleteId); } catch (err) { if (isMissingChatUser(err)) return { out: 0, refused: [] }; throw err; }
    const refused: string[] = [];
    for (let i = 0; i < cids.length; i += STREAM_PARALLEL) {
      if (Date.now() > until) throw new OutOfTime('members: out of time');
      await Promise.all(cids.slice(i, i + STREAM_PARALLEL).map(async (cid) => {
        const colon = cid.indexOf(':');
        try {
          await this.stream.channel(cid.slice(0, colon), cid.slice(colon + 1)).removeMembers([this.athleteId]);
        } catch (err) {
          if (statusOf(err) === 404) return; // the chat itself is gone
          if (!lasting(err)) throw err;
          note(this.athleteId, `member of ${cid}`, err);
          refused.push(`member of ${cid}`);
        }
      }));
    }
    return { out: cids.length - refused.length, refused };
  }

  /** The name and picture Stream keeps for the author. Somebody who never opened a chat has none. */
  async profile(): Promise<void> {
    try {
      await this.stream.partialUpdateUser({ id: this.athleteId, set: { name: FORMER_MEMBER } as never, unset: ['image'] as never });
    } catch (err) {
      if (!isMissingChatUser(err) && statusOf(err) !== 404) throw err;
    }
  }
}

/**
 * Take a deleted member's words out of every chat. `write: false` only counts. Never throws.
 * `stream`: null = there is no chat server. One that cannot be made (its keys are missing) is a failure: the
 * messages may well be there.
 */
export async function eraseChatMessages(
  db: SupabaseClient, stream: (() => StreamChat) | null, athleteId: string,
  opts: { write: boolean; budgetMs?: number },
): Promise<ChatEraseReport> {
  const report: ChatEraseReport = { found: {}, erased: 0, failed: [], left: [] };
  if (!UUID.test(athleteId)) return { ...report, failed: ['no athlete'] };
  const budget = opts.budgetMs ?? BUDGET_MS;
  const started = Date.now();
  const until = started + budget;
  const fail = (label: string, where: string, err: unknown) => { note(athleteId, where, err); report.failed.push(label); };

  const rows = new Map<Source, Text[]>();
  for (const s of CHAT_ROWS) {
    try {
      const found = await rowsWithWords(db, s, athleteId);
      rows.set(s, found);
      report.found[s.table] = found.length;
    } catch (err) { fail(`${s.table}: not read`, s.table, err); }
  }
  let client: StreamChat | null = null;
  try { client = stream?.() ?? null; } catch (err) { fail('stream: no connection (keys missing?)', 'stream client', err); }
  let messages: StreamMessage[] = [];
  let more: false | 'time' | 'unsure' = false;
  let channels: string[] | null = null;
  if (client) {
    const known = await readListed(db, athleteId);
    const had = known.cids.size;
    try {
      const all = await listChannels(client, started + budget * 0.9, undefined, known);
      // Listed to the end, but there is no time left to use it: the next run has it.
      if (Date.now() > started + budget / 3) throw new OutOfTime('channels: out of time');
      channels = all;
    } catch (err) { fail(`stream: chats not listed (${err instanceof OutOfTime ? 'out of time' : why(err)})`, 'stream channels', err); }
    if (opts.write && known.cids.size > had && (had || !channels)) await keepListed(db, athleteId, known);
  }
  if (client && channels) {
    try {
      ({ messages, more } = await streamMessages(client, channels, athleteId, started + budget / 2));
    } catch (err) {
      if (!isMissingChatUser(err)) fail(`stream: not read (${why(err)})`, 'stream search', err);
    }
    report.found.stream = messages.length;
  }

  // Ids and counts only, and before the first write.
  console.log(`[chat-erase] ${opts.write ? 'about to erase' : 'dry-run'} ${athleteId}: ${JSON.stringify(report.found)}${more ? ' (more to read)' : ''}`);
  if (more) report.failed.push(`stream: not all read (${more === 'time' ? 'out of time' : 'there may be more'})`);
  if (!opts.write || report.failed.some((f) => !f.startsWith('stream: not all read'))) return report;

  if (client && channels) {
    const eraser = new StreamEraser(db, client, channels, athleteId, started + (budget * 3) / 4);
    const odd: Array<{ m: StreamMessage; err: unknown }> = [];
    const late: string[] = [];
    const settle = (m: StreamMessage, r: PromiseSettledResult<string | null>) => {
      if (r.status === 'fulfilled') { if (r.value) report.left.push(r.value); else report.erased++; return; }
      if (r.reason instanceof OutOfTime) { late.push(m.id); return; }
      note(athleteId, `message ${m.id}`, r.reason);
      if (lasting(r.reason)) report.left.push(`message ${m.id}`);
      else odd.push({ m, err: r.reason });
    };
    /** Whatever happens next, a file whose message is gone is named. */
    const done = () => { report.left.push(...eraser.photosLeft); return report; };
    const oddLeft = () => `stream: ${odd.length} left (${why(odd[0].err)}): ${some(odd.map((o) => o.m.id))}`;
    for (let i = 0; i < messages.length; i += STREAM_PARALLEL) {
      if (Date.now() > until) { late.push(...messages.slice(i).map((m) => m.id)); break; }
      const batch = messages.slice(i, i + STREAM_PARALLEL);
      const results = await Promise.allSettled(batch.map((m) => eraser.erase(m)));
      results.forEach((r, n) => settle(batch[n], r));
    }
    // A few that failed without a clear no: once more, calmly, one at a time.
    if (odd.length <= MAX_ODD) {
      for (const { m } of odd.splice(0)) {
        if (Date.now() > until) { late.push(m.id); continue; }
        const [r] = await Promise.allSettled([eraser.erase(m, true)]);
        settle(m, r);
      }
    }
    if (late.length) report.failed.push(`stream: ${late.length} left (out of time): ${some(late)}`);

    // Still no clear no. Is Stream down, or is it these messages? The profile is a write too: if it goes through, Stream works.
    const down = odd.length > MAX_ODD || odd.some((o) => busy(o.err));
    if (down) report.failed.push(oddLeft());
    if (report.failed.length) return done();
    try {
      await eraser.profile();
      report.left.push(...odd.map((o) => `message ${o.m.id}`));
    } catch (err) {
      note(athleteId, 'stream profile', err);
      if (odd.length && !lasting(err)) { report.failed.push(oddLeft()); return done(); }
      report.left.push(...odd.map((o) => `message ${o.m.id}`), 'stream profile');
    }
    // Last at Stream: whoever is still in a chat can still be found by the next run.
    try {
      const { out, refused } = await eraser.leave(until);
      report.leftChats = out;
      report.left.push(...refused);
    } catch (err) {
      fail(`stream: still in some chats (${err instanceof OutOfTime ? 'out of time' : why(err)})`, 'stream members', err);
      return done();
    }
    done();
  }

  for (const [s, found] of rows) {
    if (!found.length) continue;
    try {
      const r = await eraseRows(db, s, athleteId, found, until);
      report.erased += r.erased;
      report.left.push(...r.left.map((id) => `${s.table} ${id}`));
    } catch (err) { fail(`${s.table}: not finished`, s.table, err); }
  }
  return report;
}

/** Older by this than now: a clock a little ahead of Stream's would make a token "not valid yet". */
const TOKEN_BACKDATE_S = 60;
/** When a chat token was made. Stream can only take back a token that says so. */
export const tokenIssuedAt = (now = Date.now()): number => Math.floor(now / 1000) - TOKEN_BACKDATE_S;

/**
 * Once more, when the login is gone and the row has no name: until then somebody who opened a shared chat could put the person back
 * in it, or write the name to Stream again. First their chat tokens stop working (those made with a time, `tokenIssuedAt`).
 * Never throws. Returns what is left, for the staff; what the first look had left of these is asked again here.
 */
export async function closeChats(db: SupabaseClient, stream: () => StreamChat, athleteId: string, left: string[], budgetMs = 10_000): Promise<string[]> {
  const out = new Set(left.filter((l) => l !== 'stream profile' && !l.startsWith('member of ')));
  if (!UUID.test(athleteId)) return [...out];
  const until = Date.now() + budgetMs;
  let eraser: StreamEraser;
  let client: StreamChat;
  try { client = stream(); eraser = new StreamEraser(db, client, [], athleteId, until); } catch (err) { note(athleteId, 'stream client', err); return [...left, 'stream: not looked at again']; }
  const twice = async (label: string, run: () => Promise<unknown>) => {
    for (let n = 0; ; n++) {
      try { await run(); return; } catch (err) {
        if (isMissingChatUser(err)) return;
        if (n === 0 && !lasting(err) && Date.now() < until) continue;
        note(athleteId, label, err);
        out.add(label);
        return;
      }
    }
  };
  await twice('stream tokens', () => client.revokeUserToken(athleteId));
  await twice('stream: still in some chats', async () => { (await eraser.leave(until)).refused.forEach((r) => out.add(r)); });
  await twice('stream profile', () => eraser.profile());
  return [...out];
}
