import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'crypto';
import { createServerClient } from '@/lib/supabase/server';
import { heldRoles, holdsStaffRole } from '@/lib/auth/roles';
import { readApprovalSwitch } from './send-approval-switch';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { inChunks } from '@/lib/supabase/by-parts';
import { PeopleNotRead } from '@/lib/notifications/people-not-read';
import { errorCode } from '@/lib/errors/swallowed';
import { OWNER_ASKED, isGroupSend } from './send-approval-kinds';

/**
 * Item 142 (Ofer, 28.12): a message to a group waits for the owner's yes. No answer = not sent. Switch `send_approval_gate`,
 * off by default; off = one read of the switch per few seconds, and every send as before.
 *
 * THE GATE is in the transport (lib/push.ts: notifyAthlete, sendPushDetailed, persistNotifications), so no sender goes round it.
 * It opens inside `withApproval` only. What it stops is captured: the finished text and the people, sent as they are once approved
 * (send-approval-run.ts). A sender that knows its time asks an hour ahead (`askTimed`) and sends itself when it may.
 *
 * THE RECORD is one app_settings row per question, `send_approval:<id>`, never deleted: what was asked, who decided and when.
 * Every write is conditional on `updated_at`, so of two taps, or two runs of a timed job, one wins. The people and the messages of a
 * captured send are in rows of their own (`send_approval_body:`), written once each and removed when it ends: the record stays small.
 */
type Db = ReturnType<typeof createServerClient>;

export const SEND_APPROVAL_KIND = 'send_approval';
export const HELD_PREFIX = 'send_approval:';
/** The people and the messages. One that no question names (the switch was not read, or the question was not written) is taken up by the minute job. */
export const BODY_PREFIX = 'send_approval_body:';
const MIN = 60_000;
export const ASK_AHEAD_MS = 60 * MIN;
/** Asked later than this before its time = "less than an hour ahead": the owner gets a full hour from the question. */
const FULL_HOUR_MS = 54 * MIN;
const KEEP_READING_MS = 3 * 24 * 60 * MIN;

/** `changed`: another question took its place. `cut`: sending began and did not finish. */
export type HeldState = 'waiting' | 'approved' | 'stopped' | 'expired' | 'changed' | 'sending' | 'sent' | 'cut';
export interface HeldText {
  /** Text + audience rule: what an approval is an approval of. */
  hash: string;
  title: string; body: string; titleEn: string | null; bodyEn: string | null;
  /** Other words on a locked phone while push_neutral_text is on (`pushCopy`), when they differ. */
  lock?: Words | null; lockEn?: Words | null;
  /** Who. Never in the record itself: a captured send keeps its people in rows of their own (`bodies`), the others work them out when they send. */
  ids: string[];
  /** The scheduled row it is of: with other words it is another question, and still the same row. */
  ref?: string;
}
type Json = Record<string, unknown>;
type Words = { title: string; body: string };
/** What a captured send is made of, as the transport was given it. */
export type HeldPart =
  | { t: 'one'; o: Json & { athleteId: string; kind: string; url: string }; he: Words; en: Words; phe?: Words; pen?: Words; /** The same words to the same person go once, whoever pressed twice before the question (`sendKey`). */ once?: true }
  | { t: 'push'; ids: string[]; payload: Json & Words }
  | { t: 'inbox'; rows: Array<Json & Words & { athleteId: string; kind: string; url: string }>; staffAlert?: boolean };
export type RoleKey = 'runner' | 'academy' | 'staff';

export interface Held {
  id: string;
  source: 'captured' | 'row' | 'job';
  /** The same send, asked again: another text, a later part. */
  group: string;
  kind: string;
  state: HeldState;
  version: string;
  texts: HeldText[];
  people: number;
  roles: Partial<Record<RoleKey, number>>;
  dueAt: string;
  answerBy: string;
  createdAt: string;
  touchedAt: string;
  /** On the owner's list from then. A captured send first waits until it stopped growing. */
  readyAt: string | null;
  /** The question reached a device of the owner's. Null at the end = never asked. */
  askedAt: string | null;
  askTries: number;
  decidedAt: string | null;
  decidedBy: string | null;
  decidedById: string | null;
  sentAt: string | null;
  sent: number | null;
  sendingAt: string | null;
  /** The yes is for the texts and the rule; people join until the time (Saturday's plan message). The count is of when it was asked. */
  mayGrow?: boolean;
  /** Captured: the rows its people and its finished messages are in, in order. Gone when it ends. */
  bodies?: string[];
  done?: number;
  /** Captured: the group that is being sent now, `from` up to `done`. Still there when a later run takes it up = it was cut in the middle of that group. */
  from?: number;
  /** Captured: how many were in groups that were cut. They are not sent to again. */
  notKnown?: number;
  /** The weeks its plan messages are about, or the date of a one-day session, when their sender said so. */
  about?: string[];
  /** Captured: kept, or left too long, because the switch could not be read. Why it was not sent, when nobody was asked. */
  unread?: true;
}
export interface HeldRow { held: Held; stamp: string }

const sha = (...v: unknown[]) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 24);
const wordsHash = (rule: unknown, w: { title: string; body: string; titleEn?: string | null; bodyEn?: string | null; lock?: Words | null; lockEn?: Words | null }) => sha(rule, w.title, w.body, w.titleEn ?? null, w.bodyEn ?? null, ...(w.lock || w.lockEn ? [w.lock ?? null, w.lockEn ?? null] : []));
const versionOf = (texts: HeldText[]) => sha([...new Set(texts.map((t) => t.hash))].sort());

// ── the switch ──
const MEMO_MS = 5_000;
/** `read`: when the switch itself was read. `at` moves on when a failed read is answered from here. */
let memo: { at: number; on: boolean; read: number } | null = null;
/** A remembered "on" holds for as long as nothing else is known. A remembered "off" is good for a minute: the switch may have gone on since. */
const OFF_GOOD_MS = 60_000;
const lastKnown = (): boolean | null => (memo && (memo.on || Math.abs(Date.now() - memo.read) < OFF_GOOD_MS) ? memo.on : null);
/** When it was last not read, with nothing known from before: the next sends of a job do not each wait for it again. */
let unreadAt: number | null = null;
const justNow = (at: number) => Date.now() - at >= 0 && Date.now() - at < MEMO_MS;
/** Tests only. */
export const resetSendApprovalMemo = () => { memo = null; unreadAt = null; pending = null; queues.clear(); };

/** Is it on. Not read: what this process last knew (`lastKnown`). Nothing known, three times over: PeopleNotRead: nobody is sent to, and nothing is marked. */
export async function sendApprovalOn(): Promise<boolean> {
  if (memo && justNow(memo.at)) return memo.on;
  if (unreadAt !== null && justNow(unreadAt)) throw new PeopleNotRead('whether a group send needs an approval');
  pending ??= readSwitch().finally(() => { pending = null; });
  return pending;
}
/** Ten sends at once ask once. */
let pending: Promise<boolean> | null = null;
async function readSwitch(): Promise<boolean> {
  const began = Date.now();
  for (let i = 0; ; i++) {
    const on = await readApprovalSwitch();
    if (on !== null) {
      memo = { at: Date.now(), on, read: Date.now() };
      unreadAt = null;
      return on;
    }
    if (memo && lastKnown() !== null) { memo.at = Date.now(); return memo.on; }
    // A read that hung took its 8 s already: not three times that out of a job's 60 s.
    if (i === 2 || Date.now() - began > 5_000) { unreadAt = Date.now(); throw new PeopleNotRead('whether a group send needs an approval'); }
    await new Promise((r) => setTimeout(r, 150 * (i + 1)));
  }
}

// ── who may pass ──
const pass = new AsyncLocalStorage<{ approved?: boolean; dropped?: boolean; off?: boolean; toOne?: boolean; name?: string; about?: string; note?: HeldNote }>();
/** What became of a send: `waits` = something of it was kept for an answer, `lost` = something of it was not sent and could not be kept. */
export interface HeldNote { waits: boolean; lost: boolean }
/** Runs a send and fills `note`, also when it throws. `about`: what the question is kept as being about (Held.about), for `waitsAbout`. */
export const withHeldNote = <T>(about: string, note: HeldNote, fn: () => Promise<T>): Promise<T> => pass.run({ ...pass.getStore(), about, note }, fn);
/** A group kind whose sender counted its people, and there is one: it goes at once, like any message to one person. */
export const withOneRecipient = <T>(fn: () => Promise<T>): Promise<T> => pass.run({ ...pass.getStore(), toOne: true }, fn);
/** Everything sent inside was approved by the owner. The only thing that opens the gate. */
export const withApproval = <T>(fn: () => Promise<T>): Promise<T> => pass.run({ approved: true }, fn);
/** Inside `withApproval`: its sender has written its own records. */
export const isApproved = (): boolean => !!pass.getStore()?.approved;
/** The caller read just now that the switch is off: not read again inside, where a read that hangs would come between a claim and its send. */
export const withGateOff = <T>(fn: () => Promise<T>): Promise<T> => pass.run({ off: true }, fn);
/** The owner stopped these, or did not answer: whatever is sent to a group inside goes nowhere, and is not asked about again. */
export const withoutGroupSends = <T>(fn: () => Promise<T>): Promise<T> => pass.run({ dropped: true }, fn);
/** What a sender calls its push, for a payload that names no kind. */
export const withSendName = <T>(name: string, fn: () => Promise<T>): Promise<T> => pass.run({ ...pass.getStore(), name }, fn);

/** A group kind that this time is for one person. Held like the others, unless the owner's list (OWNER_ASKED) says 'exempt'. */
export const onePersonGoes = (what: 'own_week' | 'read_nudge'): boolean => OWNER_ASKED[`one_person:${what}`] === 'exempt';
export const toOnePerson = <T>(what: 'own_week' | 'read_nudge', fn: () => Promise<T>): Promise<T> => (onePersonGoes(what) ? withSendName(`one_person:${what}`, fn) : fn());

/** Must this one wait? Null = no. Else the name it is held under. The switch not read = it waits too, until it is (`holdParts`). No read for an exempt kind. */
export async function heldAs(names: Array<string | null | undefined>, groupSend = false): Promise<string | null> {
  const s = pass.getStore();
  if (s?.approved || s?.off || s?.toOne || (!groupSend && !isGroupSend(s?.name, ...names))) return null;
  const on = s?.dropped || (await sendApprovalOn().catch(() => true));
  return on ? s?.name ?? names.find(Boolean) ?? 'other' : null;
}

/**
 * A club week goes to many watches: is "it is on your watch" left unsaid? The week's own message, once approved, says it. Not known, or no
 * answer in 2 s = by the last answer (an "off" of the last minute only), else unsaid: the workouts never wait for it. Never throws.
 */
export async function watchMessageHeld(): Promise<boolean> {
  const s = pass.getStore();
  if (s?.dropped || s?.off) return !!s.dropped;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((done) => { timer = setTimeout(() => done(lastKnown() ?? true), 2_000); });
  return Promise.race([sendApprovalOn().catch(() => true), late]).finally(() => clearTimeout(timer));
}

/** "Send now" of a row the minute job can send: it is left to that job (leaveForScanner), which asks first. */
export class HeldForApproval extends PeopleNotRead {
  constructor() { super('the approval of a group send'); this.name = 'HeldForApproval'; }
}
export async function rowSendWaits(): Promise<void> {
  if (!pass.getStore()?.approved && (await sendApprovalOn())) throw new HeldForApproval();
}

// ── the rows ──
/** The last three days' questions. Throws PeopleNotRead. */
export async function readHeld(db: Db, now = Date.now(), forMs = KEEP_READING_MS): Promise<HeldRow[]> {
  try {
    const rows = await fetchAllRows<{ key: string; value: string; updated_at: string }>((from, to) => db.from('app_settings').select('key, value, updated_at')
      .like('key', `${HELD_PREFIX}%`).gte('updated_at', new Date(now - forMs).toISOString()).order('key').range(from, to));
    return rows.map((r) => ({ held: JSON.parse(r.value) as Held, stamp: r.updated_at }));
  } catch (err) { throw new PeopleNotRead('the approvals of group sends', err); }
}
export async function readOneHeld(db: Db, id: string): Promise<HeldRow | null> {
  const { data, error } = await db.from('app_settings').select('value, updated_at').eq('key', HELD_PREFIX + id).maybeSingle();
  if (error) throw new PeopleNotRead('the approval of a group send', error);
  const r = data as { value: string; updated_at: string } | null;
  return r ? { held: JSON.parse(r.value) as Held, stamp: r.updated_at } : null;
}
/** Goes up with every write of this process: whoever holds the list reads it again only when it did. */
let writes = 0;
export const heldWrites = () => writes;
/** False = there is one with this id. */
export async function insertHeld(db: Db, held: Held): Promise<boolean> {
  const { error } = await db.from('app_settings').insert({ key: HELD_PREFIX + held.id, value: JSON.stringify(held), updated_at: new Date().toISOString() });
  writes++;
  if (error?.code === '23505') return false;
  if (error) throw new PeopleNotRead('the approval of a group send', error);
  return true;
}
/** Takes the people rows away. Never throws: what is left is taken by the next minute job (dropLeft), and is never sent. */
async function dropBodies(db: Db, all: string[]): Promise<void> {
  for (const keys of inChunks(all)) {
    const { error } = await db.from('app_settings').delete().in('key', keys).then((r) => r, (err: unknown) => ({ error: err }));
    if (error) console.error('[send-approval] people of a message that ended are still kept, rows:', keys.length, errorCode(error));
  }
}
/** Of the questions that ended, the people rows that are still there. */
export async function dropLeft(db: Db, held: HeldRow[], kept: string[]): Promise<void> {
  const there = new Set(kept);
  await dropBodies(db, held.flatMap(({ held: h }) => (ENDED.includes(h.state) ? (h.bodies ?? []).filter((k) => there.has(k)) : [])));
}
const ENDED: readonly HeldState[] = ['stopped', 'expired', 'changed', 'sent', 'cut'];
/** Writes it if nobody changed it since it was read. Null = somebody did. Throws when it could not be written. */
export async function saveHeld(db: Db, row: HeldRow, change: Partial<Held>): Promise<HeldRow | null> {
  const held = { ...row.held, ...change };
  const stamp = new Date(Math.max(Date.now(), Date.parse(row.stamp) + 1)).toISOString();
  const { data, error } = await db.from('app_settings').update({ value: JSON.stringify(held), updated_at: stamp })
    .eq('key', HELD_PREFIX + held.id).eq('updated_at', row.stamp).select('key');
  if (error) throw new PeopleNotRead('the approval of a group send', error);
  writes++;
  if (!data?.length) return null;
  if (held.bodies?.length && ENDED.includes(held.state)) {
    await dropBodies(db, held.bodies);
  }
  return { held, stamp };
}

const answerBy = (dueMs: number, now: number, until?: number) => Math.min(dueMs - now >= FULL_HOUR_MS ? dueMs : Math.max(dueMs, now + ASK_AHEAD_MS), until ?? Infinity);
const iso = (ms: number) => new Date(ms).toISOString();
export const isLate = (h: Held, now: number) => h.state === 'waiting' && now >= Date.parse(h.answerBy);

/** The version, how many people and of which role: worked out when it goes on the owner's list. Not read = it does not go there yet. */
export async function counted(db: Db, texts: HeldText[]): Promise<Pick<Held, 'version' | 'people' | 'roles'>> {
  const ids = [...new Set(texts.flatMap((t) => t.ids))];
  const roles: Held['roles'] = {};
  for (const part of inChunks(ids)) {
    const { data, error } = await db.from('athletes').select('id, role, extra_roles, is_academy').in('id', part);
    if (error) throw new PeopleNotRead('who a group send is for', error);
    for (const a of (data ?? []) as Array<{ role: string | null; extra_roles?: unknown; is_academy: boolean | null }>) {
      const key: RoleKey = holdsStaffRole(heldRoles(a.role, a.extra_roles)) ? 'staff' : a.is_academy ? 'academy' : 'runner';
      roles[key] = (roles[key] ?? 0) + 1;
    }
  }
  return { version: versionOf(texts), people: ids.length, roles };
}

const blank = (now: number) => ({
  id: randomUUID(), state: 'waiting' as const, createdAt: iso(now), touchedAt: iso(now), askedAt: null, askTries: 0,
  decidedAt: null, decidedBy: null, decidedById: null, sentAt: null, sent: null, sendingAt: null,
});

// ── captured ──
/** What one call of a sender put aside: written once, never again. */
interface Body { kind: string; group: string; texts: HeldText[]; parts: HeldPart[]; about?: string[]; /** The switch was not read when it was kept. */ unread?: true }
export interface HeldBody { ids: Map<string, string[]>; parts: HeldPart[] }

async function bodyRows(db: Db, keys: string[]): Promise<Array<{ key: string; value: string; updated_at: string }>> {
  const out: Array<{ key: string; value: string; updated_at: string }> = [];
  for (const some of inChunks(keys)) {
    const { data, error } = await db.from('app_settings').select('key, value, updated_at').in('key', some);
    if (error) throw new PeopleNotRead('who a group send is for', error);
    out.push(...((data ?? []) as typeof out));
  }
  return out;
}

/** Everything was read, and a part is not there: reading again does not help. */
export class PartMissing extends PeopleNotRead {}

/** The people and the messages of a captured send, in order. Throws PeopleNotRead, also when a part is missing. */
export async function readBodies(db: Db, keys: string[]): Promise<HeldBody> {
  const by = new Map((await bodyRows(db, keys)).map((r) => [r.key, r.value]));
  if (keys.some((k) => !by.has(k))) throw new PartMissing('who a group send is for');
  const ids = new Map<string, Set<string>>(), parts: HeldPart[] = [];
  for (const k of keys) {
    const b = JSON.parse(by.get(k)!) as Body;
    parts.push(...b.parts);
    for (const t of b.texts) { const set = ids.get(t.hash) ?? new Set<string>(); t.ids.forEach((id) => set.add(id)); ids.set(t.hash, set); }
  }
  return { ids: new Map([...ids].map(([h, v]) => [h, [...v]])), parts };
}

/** What waits for an answer or for its turn to go out, person by person, and since when. Not what was stopped, was not answered in time, or ended. Throws PeopleNotRead. */
export async function openParts(db: Db, now = Date.now()): Promise<Array<{ part: Extract<HeldPart, { t: 'one' }>; at: number }>> {
  const { data, error } = await db.from('app_settings').select('key').like('key', `${BODY_PREFIX}%`);
  if (error) throw new PeopleNotRead('who a group send is for', error);
  const keys = ((data ?? []) as Array<{ key: string }>).map((r) => r.key);
  if (!keys.length) return [];
  const over = new Set((await readHeld(db, now)).flatMap(({ held: h }) => (ENDED.includes(h.state) || isLate(h, now) ? h.bodies ?? [] : [])));
  return (await bodyRows(db, keys.filter((k) => !over.has(k)))).flatMap((r) => (JSON.parse(r.value) as Body).parts.flatMap((part) => (part.t === 'one' ? [{ part, at: Date.parse(r.updated_at) }] : [])));
}

/** One writer per send in this process: what its senders hand over at the same moment is one row. */
interface Queue { parts: Array<{ part: HeldPart[]; texts: HeldText[]; about?: string; ok: () => void; no: (e: unknown) => void }>; busy: boolean }
const queues = new Map<string, Queue>();
/** A later part of the same send joins it within this time, while it is not on the owner's list yet. */
const JOIN_MS = 2 * MIN;
const uuidOf = (...v: unknown[]) => { const h = createHash('sha256').update(JSON.stringify(v)).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };
const noIds = (texts: HeldText[]) => [...new Map(texts.map((t) => [t.hash, { ...t, ids: [] }])).values()];

const aboutOf = (parts: HeldPart[], more: string[] = []) => { const all = [...new Set([...more, ...parts.flatMap((p) => (p.t === 'one' && typeof p.o.about === 'string' ? [p.o.about] : []))])]; return all.length ? { about: all } : {}; };
const capturedOf = (id: string, now: number, group: string, kind: string, texts: HeldText[], bodies: string[], parts: HeldPart[], about: string[] = []): Held => ({
  ...aboutOf(parts, about),
  ...blank(now), id, source: 'captured', group, kind, texts: noIds(texts), bodies, done: 0, version: '', people: 0, roles: {}, dueAt: iso(now), answerBy: iso(answerBy(now, now)), readyAt: null,
});

async function writeParts(db: Db, group: string, kind: string, batch: Queue['parts']): Promise<void> {
  const on = await sendApprovalOn().catch(() => null), began = Date.now();
  const texts = batch.flatMap((b) => b.texts), key = BODY_PREFIX + randomUUID();
  const about = [...new Set(batch.flatMap((b) => b.about ?? []))];
  const body: Body = { kind, group, texts, parts: batch.flatMap((b) => b.part), ...(about.length ? { about } : {}), ...(on === null ? { unread: true as const } : {}) };
  const { error } = await db.from('app_settings').insert({ key, value: JSON.stringify(body), updated_at: iso(Date.now()) });
  if (error) throw new PeopleNotRead('the approval of a group send', error);
  // It is kept. Not known if anybody has to be asked, or no question written below: the minute job takes it up (takeUnasked).
  if (!on) return;
  try {
    for (let i = 0; i < 5 && Date.now() - began < WRITE_MS; i++) {
      const now = Date.now(), mine = (await readHeld(db, now)).filter(({ held: h }) => h.group === group && h.source === 'captured');
      const open = mine.find(({ held: h }) => h.state === 'waiting' && !h.readyAt && now - Date.parse(h.touchedAt) < JOIN_MS);
      if (open) {
        if (await saveHeld(db, open, { texts: noIds([...open.held.texts, ...texts]), bodies: [...(open.held.bodies ?? []), key], touchedAt: iso(now), ...aboutOf(body.parts, [...(open.held.about ?? []), ...about]) })) return;
        // Two servers at once work out the same id, so the second one finds the first one's and joins it.
      } else if (await insertHeld(db, capturedOf(uuidOf(group, mine.map(({ held: h }) => h.id).sort(), iso(now).slice(0, 10)), now, group, kind, texts, [key], body.parts, about))) return;
    }
  } catch (err) { console.warn('[send-approval] kept, its question comes with the minute job:', kind, errorCode(err)); }
}
/** A writer that is this late leaves the question to the minute job, which takes up what is older than UNASKED_MS: never both. */
const WRITE_MS = 10_000, UNASKED_MS = MIN;

/** An approved captured send that could not be finished in this time stays unfinished; one that nobody was asked about is not begun after it. */
export const FINISH_MS = 2 * 60 * MIN;
/** Older than this, what no question names may be of one that ended and is off the list (KEEP_READING_MS): then it is taken away. */
const UNASKED_FOR_MS = 24 * 60 * MIN;
/** What was kept and no question names: one question for what belongs together, as if it had been held by then. `on` false = nobody has to be asked, it is sent.
 * Null = the switch is not read: only what is too old whatever it says is taken up, so nothing is asked and nothing is sent. */
export async function takeUnasked(db: Db, held: HeldRow[], keys: string[], on: boolean | null, now: number): Promise<void> {
  const known = new Set(held.flatMap((r) => r.held.bodies ?? [])), fresh = keys.filter((k) => !known.has(k)).sort();
  if (!fresh.length) return;
  const all = (await bodyRows(db, fresh)).map((r) => ({ key: r.key, at: Date.parse(r.updated_at), body: JSON.parse(r.value) as Body })).sort((a, b) => a.at - b.at);
  // Of a question that ended more than three days ago, whose people could not be taken away then: it was answered, so it is not listed again.
  const ended = all.some((r) => now - r.at >= UNASKED_FOR_MS) ? new Set((await readHeld(db, now, now)).flatMap((r) => r.held.bodies ?? [])) : new Set<string>();
  if (ended.size) await dropBodies(db, all.filter((r) => ended.has(r.key)).map((r) => r.key));
  const rows = all.filter((r) => !ended.has(r.key)), old = rows.filter((r) => now - r.at >= UNASKED_FOR_MS);
  if (old.length) console.error('[send-approval] kept for more than a day without a question, not sent:', [...new Set(old.map((r) => r.body.kind))].join(', '), 'people:', new Set(old.flatMap((r) => r.body.texts.flatMap((t) => t.ids))).size);
  // Too old to be sent, or to be asked about: its question is written down as one whose time passed, and closed as "not sent" (`closeUnsent`).
  const isOld = (r: { at: number }) => now - r.at > (on ? ASK_AHEAD_MS : FINISH_MS);
  for (const late of on === null ? [true] : [true, false]) for (const group of new Set(rows.filter((r) => isOld(r) === late).map((r) => r.body.group))) {
    const some = rows.filter((r) => isOld(r) === late && r.body.group === group);
    if (now - some[some.length - 1].at < UNASKED_MS) continue; // its question, or its inbox part, may still be on its way
    const texts = some.flatMap((r) => r.body.texts);
    const h = capturedOf(uuidOf(some[0].key), some[0].at, group, some[0].body.kind, texts, some.map((r) => r.key), some.flatMap((r) => r.body.parts), some.flatMap((r) => r.body.about ?? []));
    console.warn('[send-approval] kept without a question:', h.kind, late ? 'too late, not sent.' : on ? 'asking.' : 'sending.', 'people:', new Set(texts.flatMap((t) => t.ids)).size);
    await insertHeld(db, late ? { ...h, ...(on === null || some.some((r) => r.body.unread) ? { unread: true as const } : {}) } : on ? h : { ...h, state: 'approved', readyAt: iso(now) });
  }
}

/** Writes these down instead of sending them, in one write. Throws PeopleNotRead when it could not be written: nothing was sent and nothing waits. */
export function holdParts(kind: string, url: string | null | undefined, part: HeldPart[], texts: Array<Words & { titleEn?: string; bodyEn?: string; lock?: Words; lockEn?: Words; ids: string[] }>): Promise<void> {
  if (pass.getStore()?.dropped) return Promise.resolve();
  const { note, about } = pass.getStore() ?? {};
  // Two of these with one page are two questions when they are about two things: one can be called off without the other.
  const group = `captured:${kind}:${url ?? ''}${about ? `:${about}` : ''}`;
  const q: Queue = queues.get(group) ?? { parts: [], busy: false };
  queues.set(group, q);
  const byHash = new Map<string, HeldText>();
  for (const t of texts) {
    const hash = wordsHash(kind, t), same = byHash.get(hash);
    if (same) same.ids.push(...t.ids); else byHash.set(hash, { titleEn: null, bodyEn: null, ...t, ids: [...t.ids], hash });
  }
  const done = new Promise<void>((ok, no) => q.parts.push({ part, ok, no, texts: [...byHash.values()], ...(about ? { about } : {}) }));
  if (!q.busy) {
    q.busy = true;
    void (async () => {
      while (q.parts.length) {
        const batch = q.parts.splice(0);
        try { await writeParts(createServerClient(), group, kind, batch); batch.forEach((b) => b.ok()); } catch (err) {
          console.error('[send-approval] LOST, not written down, so not sent and not waiting:', kind, 'people:', new Set(batch.flatMap((b) => b.texts.flatMap((t) => t.ids))).size, errorCode(err));
          batch.forEach((b) => b.no(err));
        }
      }
      queues.delete(group);
    })();
  }
  return note ? done.then(() => { note.waits = true; }, (err) => { note.lost = true; throw err; }) : done;
}

/**
 * A message of this kind about this: does it still `wait`, for the answer or approved and about to go; or did the last question about it, asked at
 * `since` or later, end `unsent`: refused, not answered, called off. Null = neither, or not read.
 */
export async function saidAbout(db: Db, kind: string, about: string, since: string | null = null): Promise<'waits' | 'unsent' | null> {
  try {
    const now = Date.now(), mine = (await readHeld(db, now)).map((r) => r.held).filter((h) => h.kind === kind && !!h.about?.includes(about));
    if (mine.some((h) => h.state === 'approved' || h.state === 'sending' || (h.state === 'waiting' && !isLate(h, now)))) return 'waits';
    const last = mine.filter((h) => since && Date.parse(h.createdAt) >= Date.parse(since)).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1);
    return last && (['stopped', 'expired', 'changed'].includes(last.state) || isLate(last, now)) ? 'unsent' : null;
  } catch (err) { console.warn('[send-approval] whether a message waits was not read:', kind, errorCode(err)); return null; }
}

/** What these are about is gone: whatever waits, or was approved and did not begin to go, never goes. `kind`: only that message. Answers their kinds. Throws PeopleNotRead. */
export async function callOff(db: Db, about: string, kind?: string): Promise<Set<string>> {
  const off = new Set<string>();
  for (const { held } of await readHeld(db)) {
    if (!held.group.endsWith(`:${about}`) || (kind && held.kind !== kind)) continue;
    for (let i = 0; i < 4; i++) {
      const r = await readOneHeld(db, held.id);
      if (!r || !['waiting', 'approved'].includes(r.held.state)) break;
      if (await saveHeld(db, r, { state: 'changed' })) { off.add(held.kind); break; }
    }
  }
  return off;
}

// ── asked ahead ──
export interface AskText extends Words { titleEn?: string | null; bodyEn?: string | null; ids: string[]; /** The hash of it, when the caller worked it out. By default it is of the rule and the words. */ sameHash?: string; ref?: string }
export interface Ask {
  source?: 'row' | 'job';
  /** The send, whatever its text: the job and its date. */
  group: string;
  kind: string;
  /** Epoch ms. */
  dueAt: number;
  /** After this the job sends no more. */
  until?: number;
  /** Who the rule picks: "all", a pack's id. Another rule is another question. */
  rule: unknown;
  texts: AskText[];
  /** Its words change by themselves until it goes (how many are coming): with the switch off a stop counts for whatever they are then. */
  anyText?: boolean;
  /** Its people, and with them new texts, come one by one: a new text is a question of its own beside the first, which stands. */
  grows?: boolean;
}
/** The hash a caller works out itself: of the rule and of all the words. */
export const sameHashOf = (rule: unknown, words: unknown): string => sha(rule, words);
/** Of one text: may it go, must it wait, or is it over. `held` = the approved question it belongs to. */
export type Say = { say: 'send' | 'wait' | 'drop'; held?: HeldRow };

/** What the owner said about each text of this send; whatever was not asked yet is asked. Throws PeopleNotRead. */
export async function askTexts(db: Db, a: Ask, now = Date.now(), known?: HeldRow[]): Promise<Say[]> {
  const mine = (known ?? await readHeld(db, now)).filter((r) => r.held.group === a.group);
  const hashes = a.texts.map((t) => t.sameHash ?? wordsHash(a.rule, t));
  const says = hashes.map((hash): Say | null => {
    const has = mine.filter((r) => r.held.texts.some((t) => t.hash === hash));
    const yes = has.find((r) => ['approved', 'sending', 'sent'].includes(r.held.state));
    if (yes) return { say: now >= a.dueAt ? 'send' : 'wait', held: yes };
    return has.some((r) => ['stopped', 'expired', 'cut'].includes(r.held.state) || isLate(r.held, now)) ? { say: 'drop' } : null;
  });
  const waiting = mine.filter((r) => r.held.state === 'waiting' && !isLate(r.held, now));
  const asked = new Set(waiting.flatMap((r) => r.held.texts.map((t) => t.hash)));
  const open = [...new Set(hashes.filter((h, i) => !says[i] && !(a.grows && asked.has(h))))];
  if (!open.length || open.some((h) => !asked.has(h))) {
    // Another text, or nothing left to ask about: the question that stands is no longer what would be sent.
    if (!a.grows) for (const r of waiting) await saveHeld(db, r, { state: 'changed' });
    const by = answerBy(a.dueAt, now, a.until);
    if (open.length && by > now) {
      const texts = open.map((hash): HeldText => {
        const same = a.texts.filter((_, i) => hashes[i] === hash), t = same[0];
        return { hash, title: t.title, body: t.body, titleEn: t.titleEn ?? null, bodyEn: t.bodyEn ?? null, ids: [...new Set(same.flatMap((x) => x.ids))], ...(t.ref ? { ref: t.ref } : {}) };
      });
      const count = await counted(db, texts);
      await insertHeld(db, {
        ...blank(now), source: a.source ?? 'job', group: a.group, kind: a.kind, texts: texts.map((t) => ({ ...t, ids: [] })), ...count,
        dueAt: iso(a.dueAt), answerBy: iso(by), readyAt: iso(now), ...(a.grows ? { mayGrow: true } : {}),
      });
    }
  }
  return says.map((s) => s ?? { say: 'wait' });
}

const idsOf = (rows: Array<HeldRow | undefined>) => [...new Set(rows.flatMap((r) => (r ? [r.held.id] : [])))];
/** Takes the approved questions for sending: from here "stop" comes too late. False = one was stopped meanwhile: send nothing. */
export async function startSending(db: Db, rows: Array<HeldRow | undefined>): Promise<boolean> {
  for (const id of idsOf(rows)) {
    for (let i = 0; ; i++) {
      const r = await readOneHeld(db, id);
      if (!r || !['approved', 'sending', 'sent'].includes(r.held.state) || i === 4) return false;
      if (r.held.state !== 'approved' || (await saveHeld(db, r, { state: 'sending', sendingAt: iso(Date.now()) }))) break;
    }
  }
  return true;
}
/** Sent; `n` devices more, said on the first: on the others the number is not known. Null = this sender does not count devices. Never throws: it went out, and a record that stays "sending" sends nothing again. */
export async function markSent(db: Db, rows: Array<HeldRow | undefined>, n: number | null): Promise<void> {
  for (const [i, id] of idsOf(rows).entries()) {
    try {
      const r = await readOneHeld(db, id);
      if (r) await saveHeld(db, r, { state: 'sent', sentAt: iso(Date.now()), sent: i || n === null ? r.held.sent : (r.held.sent ?? 0) + n });
    } catch (err) { console.error('[send-approval] sent, not marked as sent:', id, errorCode(err)); }
  }
}

/**
 * With the switch off again: the questions of the last day, when the owner stopped any of them. A "stop" outlives the switch; a question
 * nobody answered does not. Not read = none, so the switch off is as it was before there was one. Never throws.
 */
export async function stopsBefore(now = Date.now()): Promise<HeldRow[]> {
  try {
    const rows = await readHeld(createServerClient({ shortReads: true }), now, 24 * 60 * MIN);
    return rows.some((r) => r.held.state === 'stopped') ? rows : [];
  } catch (err) { console.error('[send-approval] the switch is off, and what was stopped before was not read:', errorCode(err)); return []; }
}
/** Was this text of the group stopped; without a text, was the last question of the group. */
export function isStopped(rows: HeldRow[], group: string, hash?: string): boolean {
  const mine = rows.map((r) => r.held).filter((h) => h.group === group && h.state !== 'changed' && (!hash || h.texts.some((t) => t.hash === hash)));
  return mine.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1)?.state === 'stopped';
}

/** Approved and due: sends inside. Null = the owner stopped it at the last moment, and nothing was sent. */
export type ApprovedSend = <T>(send: () => Promise<T>, count: (r: T) => number | null) => Promise<T | null>;
/**
 * For a timed job whose send is one thing (its texts all go, or none). Called from an hour before the time, and again when it is due:
 * null = the switch is off, go as always (what the owner stopped before that is still a 'drop'). 'wait' = not now, mark nothing. 'drop' = not to be sent: mark it as done.
 * Throws PeopleNotRead: not known, so nothing is sent and nothing marked, and the next run asks again.
 */
export async function askTimed(db: Db, a: Ask, now = Date.now()): Promise<null | 'wait' | 'drop' | ApprovedSend> {
  if (!(await sendApprovalOn())) {
    const stops = await stopsBefore(now);
    const stopped = a.anyText || !a.texts.length ? isStopped(stops, a.group) : a.texts.some((t) => isStopped(stops, a.group, t.sameHash ?? wordsHash(a.rule, t)));
    return stopped ? 'drop' : null;
  }
  const says = await askTexts(db, a, now);
  if (says.some((s) => s.say === 'drop')) return 'drop';
  if (!says.length || says.some((s) => s.say === 'wait')) return 'wait';
  const rows = says.map((s) => s.held);
  return async (send, count) => {
    if (!(await startSending(db, rows))) return null;
    const r = await withApproval(send);
    await markSent(db, rows, count(r));
    return r;
  };
}
/** For a job's early look: is it on? Not read = no early look; the look at the time itself says so (askTimed). */
export const asksAhead = async (): Promise<boolean> => { try { return await sendApprovalOn(); } catch { return false; } };

// ── the owner's answer ──
export async function decideHeld(
  db: Db, p: { id: string; answer: 'approve' | 'stop'; version: string; by: string; byId: string | null }, now = Date.now(),
): Promise<{ held: Held; refused?: 'changed' | 'decided' } | null> {
  const want = p.answer === 'approve' ? 'approved' : 'stopped';
  for (let i = 0; i < 4; i++) {
    const r = await readOneHeld(db, p.id);
    if (!r || !r.held.readyAt) return null;
    const h = r.held;
    if (h.state === 'changed') {
      // What stands in its place, when something does.
      const refs = new Set(h.texts.flatMap((t) => (t.ref ? [t.ref] : [])));
      const next = (await readHeld(db, now)).filter((x) => (x.held.group === h.group || x.held.texts.some((t) => t.ref && refs.has(t.ref))) && x.held.readyAt && x.held.state !== 'changed').sort((a, b) => b.held.createdAt.localeCompare(a.held.createdAt))[0];
      return { held: next?.held ?? h, refused: 'changed' };
    }
    if (h.version !== p.version) return { held: h, refused: 'changed' };
    if (h.state === want || (want === 'approved' && (h.state === 'sending' || h.state === 'sent'))) return { held: h };
    // "Stop" after "approve" still counts until the sending began.
    if (isLate(h, now) || !(h.state === 'waiting' || (h.state === 'approved' && want === 'stopped'))) return { held: h, refused: 'decided' };
    const saved = await saveHeld(db, r, { state: want, decidedAt: iso(now), decidedBy: p.by, decidedById: p.byId });
    if (saved) return { held: saved.held };
  }
  throw new PeopleNotRead('the approval of a group send');
}
