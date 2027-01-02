import type { createServerClient } from '@/lib/supabase/server';
import { SUPER_USER_EMAIL } from '@/lib/constants';
import { errorCode } from '@/lib/errors/swallowed';
import { sessionStands } from '@/lib/day-session/stands';
import { createHash } from 'crypto';
import {
  notifyAthletes, persistNotifications, sendPushDetailed, sendPushLocalized, subscriptionsForAthletes, type NotifyAthleteOptions, type PushPayload,
} from '@/lib/push';
import { sendApprovalAskCopy } from '@/lib/notifications/catalog';
import { QUIET_DEFERRED_KIND } from '@/lib/notifications/quiet-hours';
import { isPeopleNotRead } from '@/lib/notifications/people-not-read';
import { nextRecurrence } from '@/lib/notifications/scheduling';
import { isReminderKind, reminderPeople, reminderWho } from '@/lib/survey-reminders';
import { claimApproved, isOut, recordedBy, wentOut } from '@/lib/plan-builder/week-told';
import { ACADEMY_REMINDER_KINDS } from '@/lib/academy/testReminders';
import { stillSo } from '@/lib/notifications/send-approval-still';
import { surveyReminderBody } from '@/lib/notifications/copy';
import { surveyAudienceIds } from '@/lib/surveys';
import { pushKindName } from '@/lib/notifications/kind-names';
import {
  ASK_AHEAD_MS, BODY_PREFIX, FINISH_MS, PartMissing, SEND_APPROVAL_KIND, askTexts, counted, dropLeft, heldWrites, isLate, isStopped, readBodies, readHeld, saveHeld, sendApprovalOn, takeUnasked, withApproval, type Held, type HeldPart, type HeldRow, type Say,
} from './send-approval';

/**
 * Item 142, the minute job's part (cron/notifications, before its own rows): puts new questions before the owner, closes the ones
 * nobody answered, and sends what was captured and approved. Switch off = one read.
 */
type Db = ReturnType<typeof createServerClient>;

export const HELD_URL = '/dashboard/staff/send-approvals';
/** A captured send has stopped growing. */
const SETTLED_MS = 15_000;
/** A run that began to send and is not heard of: the function's own limit is 60 s. */
const CUT_MS = 3 * 60_000;
const CHUNK = 25;
const ASK_TRIES = 5;

// ── rows of scheduled_notifications ──
export interface DueRow {
  id: string; kind: string | null; title_he: string | null; body_he: string | null; title_en?: string | null; body_en?: string | null; url?: string | null; image_url?: string | null;
  audience_type: string; audience_id: string | null; next_run_at: string; survey_id?: string | null; created_at?: string | null; schedule_type?: string | null;
}
const TEN_MIN = 600_000;
/**
 * One message to three packs is three rows: one question. The same words at another hour are another question, so each is stopped until its own hour.
 * "Send now" has no hour: its rows are due from the moment each was written, seconds apart.
 */
const rowGroup = (n: DueRow) => `row:${createHash('sha256').update(JSON.stringify([n.kind, n.title_he, n.body_he, n.title_en ?? null, n.body_en ?? null, n.url ?? null, n.image_url ?? null, n.schedule_type === 'now' ? Math.floor(Date.parse(n.next_run_at) / TEN_MIN) : Date.parse(n.next_run_at)])).digest('hex').slice(0, 24)}`;
const rowRule = (n: DueRow) => [n.id, Date.parse(n.next_run_at), n.audience_type, n.audience_id, n.title_he, n.body_he, n.title_en ?? null, n.body_en ?? null, n.url ?? null, n.image_url ?? null];

/** What the owner said about this row. Not read = wait. Only looks, never asks: `askRows` does. */
export function rowVerdict(n: DueRow, held: HeldRow[] | null, now: number): Say {
  if (n.kind === QUIET_DEFERRED_KIND) return { say: 'send' };
  if (!held) return { say: 'wait' };
  const hash = rowHash(n), has = held.filter((r) => r.held.source === 'row' && r.held.texts.some((t) => t.hash === hash));
  const yes = has.find((r) => ['approved', 'sending', 'sent'].includes(r.held.state));
  if (yes) return { say: 'send', held: yes };
  return { say: has.some((r) => ['stopped', 'expired', 'cut'].includes(r.held.state) || isLate(r.held, now)) ? 'drop' : 'wait' };
}
/** The owner stopped this very row: it can be taken off at once, whatever becomes of the switch. */
export const rowStopped = (n: DueRow, held: HeldRow[]): boolean => held.length > 0 && isStopped(held.filter((r) => r.held.source === 'row'), rowGroup(n), rowHash(n));
const rowHash = (n: DueRow) => createHash('sha256').update(JSON.stringify(rowRule(n))).digest('hex').slice(0, 24);

async function rowPeople(db: Db, n: DueRow): Promise<string[]> {
  const ids = await surveyAudienceIds(db, n.audience_type, n.audience_id, { orThrow: true });
  if (!isReminderKind(n.kind) || !n.survey_id) return ids;
  const { data, error } = await db.from('survey_responses').select('athlete_id').eq('survey_id', n.survey_id);
  if (error) throw error;
  const answered = new Set((data ?? []).map((r: { athlete_id: string }) => r.athlete_id));
  return reminderPeople(reminderWho(n.kind), ids, answered);
}

async function askRows(db: Db, held: HeldRow[], now: number): Promise<void> {
  const { data, error } = await db.from('scheduled_notifications').select('*').eq('status', 'scheduled')
    .not('kind', 'in', `(${[...ACADEMY_REMINDER_KINDS, QUIET_DEFERRED_KIND].join(',')})`).lte('next_run_at', new Date(now + ASK_AHEAD_MS).toISOString()).order('next_run_at');
  if (error) throw error;
  const groups = new Map<string, DueRow[]>();
  for (const n of (data ?? []) as DueRow[]) {
    if (rowStopped(n, held)) { await dropRow(db, n, now); continue; }
    if (now - Date.parse(n.created_at ?? '') < SETTLED_MS) continue; // the rest of its packs may still be on their way
    groups.set(rowGroup(n), [...(groups.get(rowGroup(n)) ?? []), n]);
  }
  for (const [group, rows] of groups) {
    try {
      // The people are read only for a row nobody was asked about: the question keeps the counts it was asked with.
      const texts = await Promise.all(rows.map(async (n) => ({
        title: n.title_he ?? '', body: n.body_he ?? '', titleEn: n.title_en, bodyEn: isReminderKind(n.kind) ? surveyReminderBody(n.body_he ?? '', 'en') : n.body_en, sameHash: rowHash(n), ref: n.id,
        ids: held.some((r) => r.held.texts.some((t) => t.hash === rowHash(n)) && r.held.state !== 'changed') ? [] : await rowPeople(db, n),
      })));
      const known = held.filter((r) => r.held.group === group);
      const isNew = texts.some((t) => !known.some((r) => r.held.state !== 'changed' && r.held.texts.some((x) => x.hash === t.sameHash)));
      // A new pack beside ones already asked about: all that still wait are asked again together, with their people.
      const full = isNew ? await Promise.all(texts.map(async (t, i) => (t.ids.length ? t : { ...t, ids: await rowPeople(db, rows[i]) }))) : texts;
      await askTexts(db, { source: 'row', group, kind: rows[0].kind || 'custom', dueAt: Math.max(...rows.map((n) => Date.parse(n.next_run_at))), rule: null, texts: full }, now, held);
    } catch (err) { console.error('[send-approval] not asked, so it waits:', group, errorCode(err)); }
  }
  // Cancelled or changed by the staff meanwhile: there is nothing left to answer.
  for (const r of held) if (r.held.source === 'row' && r.held.state === 'waiting' && !isLate(r.held, now) && !groups.has(r.held.group)) await saveHeld(db, r, { state: 'changed' });
}

/** A due row that was stopped, or that nobody answered: cancelled; a repeating one goes on to its next time. Nothing was sent. */
export async function dropRow(db: Db, n: DueRow & { recur_interval?: number | null; recur_unit?: string | null }, now: number): Promise<void> {
  const again = n.schedule_type === 'recurring' && n.recur_interval && n.recur_unit;
  const { error } = await db.from('scheduled_notifications')
    .update({ ...(again ? { next_run_at: nextRecurrence(n.next_run_at, n.recur_interval!, n.recur_unit!, now) } : { status: 'cancelled' }), updated_at: new Date(now).toISOString() })
    .eq('id', n.id).eq('status', 'scheduled').eq('next_run_at', n.next_run_at);
  if (error) console.error('[send-approval] not approved, not taken off:', n.id, errorCode(error)); // the next run does it; it is not sent
}

// ── the question to the owner ──
const clock = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));

type Say2 = { title: string; body: string };
const each = (all: Array<Say2 | null | undefined>): Say2[] => [...new Map(all.flatMap((t) => (t ? [[`${t.title}\n${t.body}`, t] as const] : []))).values()];
const joined = (all: Say2[]): string => all.map((t) => [t.title, t.body].filter(Boolean).join('\n')).join('\n\n');
/** One text: its title and its body. Several: the first one's title, and all of them in the body. */
const shown = (all: Say2[]): Say2 => (all.length === 1 ? all[0] : { title: all[0]?.title ?? '', body: joined(all) });

/** Every text that goes out for this question, each one once. English and the locked phone's words only where they are other words. */
export function textOf(h: Held): { title: string; text: string; titleEn: string | null; bodyEn: string | null; lockScreen: string | null; lockScreenEn: string | null } {
  const he = each(h.texts), en = each(h.texts.map((t) => ({ title: t.titleEn || t.title, body: t.bodyEn || t.body })));
  const lock = each(h.texts.map((t) => t.lock)), lockEn = each(h.texts.map((t) => t.lockEn));
  const main = shown(he), english = joined(en) === joined(he) ? null : shown(en);
  return { title: main.title, text: main.body, titleEn: english?.title ?? null, bodyEn: english?.body ?? null, lockScreen: joined(lock) || null, lockScreenEn: joined(lockEn) || null };
}

/** The buttons are on the notification only when it shows every word that will go out. Else it is a tap away, on the page. */
export function askOf(h: Held, locale: unknown): { copy: { title: string; body: string }; buttons: boolean } {
  const t = textOf(h), { cut, ...copy } = sendApprovalAskCopy(locale, {
    what: pushKindName(h.kind, null) ?? '', people: h.people, time: clock(h.dueAt), text: joined(each(h.texts)), count: h.mayGrow ? 'grows' : h.source === 'captured' ? 'exact' : 'now',
  });
  return { copy, buttons: !cut && t.titleEn === null && !t.lockScreen && !t.lockScreenEn };
}

/** To the owner's own devices, and once in their inbox. True = a device took it. Never throws. */
async function askOwner(db: Db, h: Held): Promise<boolean> {
  try {
    const { data } = await db.from('athletes').select('id').eq('email', SUPER_USER_EMAIL).maybeSingle();
    const owner = (data as { id?: string } | null)?.id;
    if (!owner) return false;
    const url = `${HELD_URL}?id=${h.id}`;
    const subs = await subscriptionsForAthletes([owner]);
    const { sent, byAthlete } = await sendPushLocalized(subs, (locale) => {
      const ask = askOf(h, locale);
      return { ...ask.copy, kind: SEND_APPROVAL_KIND, url, tag: `send-approval-${h.id}`, ...(ask.buttons ? { approval: { id: h.id, version: h.version } } : {}) };
    });
    if (!h.askTries) await persistNotifications([{ athleteId: owner, kind: SEND_APPROVAL_KIND, ...askOf(h, 'he').copy, url }], byAthlete);
    return sent > 0;
  } catch (err) { console.error('[send-approval] the owner was not asked:', h.id, errorCode(err)); return false; }
}

// ── captured sends ──
const optsOf = (p: Extract<HeldPart, { t: 'one' }>): NotifyAthleteOptions => ({
  ...(p.o as unknown as NotifyAthleteOptions), title: undefined, body: undefined, copy: (l) => (l === 'en' ? p.en : p.he),
  ...(p.phe ? { pushCopy: (l) => (l === 'en' ? p.pen ?? p.phe! : p.phe!) } : {}),
});

/** Of the parts marked `once`: those that say again what an earlier one says to the same person. By their place, which never changes. */
function saidBefore(parts: HeldPart[]): Set<number> {
  const seen = new Set<string>(), out = new Set<number>();
  parts.forEach((p, i) => {
    if (p.t !== 'one' || !p.once) return;
    const key = JSON.stringify([p.o.athleteId, p.o.kind, p.o.url, p.he.title, p.he.body, p.en.title, p.en.body]);
    if (seen.has(key)) out.add(i); else seen.add(key);
  });
  return out;
}

/**
 * Sends an approved captured send, part by part. How far it got is written BEFORE each group of 25, so a run that is cut is finished
 * by the next one and nobody gets it twice; whoever was in the group that was cut is not sent to again, and is counted as "not known" (`notKnown`).
 */
async function release(db: Db, row: HeldRow, until: number): Promise<void> {
  if (!(await sessionStands(db, row.held))) {
    console.warn('[send-approval] its session is gone, so it is not sent:', row.held.id, row.held.kind);
    await saveHeld(db, row, { state: row.held.state === 'sending' ? 'cut' : 'changed' });
    return;
  }
  const { parts } = await readBodies(db, row.held.bodies ?? []), again = saidBefore(parts);
  // It stopped in the middle of a group, and part of it may have gone.
  const cutFrom = row.held.state === 'sending' ? row.held.from : undefined;
  const cut = cutFrom === undefined ? [] : parts.slice(cutFrom, row.held.done ?? 0).flatMap((p, n) => (p.t === 'one' ? (again.has(cutFrom + n) ? [] : [p.o.athleteId]) : p.t === 'push' ? p.ids : []));
  const notKnown = (row.held.notKnown ?? 0) + new Set(cut).size;
  let at: HeldRow | null = await saveHeld(db, row, { from: undefined, ...(notKnown ? { notKnown } : {}), state: 'sending', sendingAt: new Date().toISOString() });
  if (!at) return; // stopped, or another run has it
  const byAthlete: Record<string, number> = {};
  const add = (more: Record<string, number>) => { for (const [id, n] of Object.entries(more)) byAthlete[id] = (byAthlete[id] ?? 0) + n; };
  let sent = at.held.sent ?? 0;
  for (let i = at.held.done ?? 0; i < parts.length;) {
    if (Date.now() >= until) { if (at.held.from !== undefined) await saveHeld(db, at, { from: undefined }).catch(() => null); return; } // it stays "sending"; the next run goes on once CUT_MS passed
    const p = parts[i];
    let next = i + 1;
    if (p.t === 'one') while (next < parts.length && next - i < CHUNK && parts[next].t === 'one') next++;
    const before = at;
    at = await saveHeld(db, at, { done: next, from: i, sent, sendingAt: new Date().toISOString() });
    if (!at) return;
    try {
      await withApproval(async () => {
        if (p.t === 'one') {
          const list = parts.slice(i, next).filter((_, n) => !again.has(i + n)).map((x) => optsOf(x as Extract<HeldPart, { t: 'one' }>));
          // Still so first: whoever is left out here is not recorded as told.
          const so = await stillSo(db, list);
          // But whom an earlier try of this release recorded hears it: they count as told, and nobody else would tell them.
          const mine = await recordedBy(db, row.held.id, list.filter((_, n) => !so[n]));
          const go = await claimApproved(db, row.held.id, list.filter((x, n) => so[n] || mine.has(x))), results = await notifyAthletes(go);
          for (const r of results) if (r.status === 'fulfilled') sent += r.value.delivered ?? 0;
          await wentOut(db, go.flatMap((n, k) => (n.tells && isOut(results[k]) ? [{ athleteId: n.athleteId, marks: n.tells.marks }] : [])));
        } else if (p.t === 'push') {
          const r = await sendPushDetailed(await subscriptionsForAthletes(p.ids, { orThrow: true }), p.payload as unknown as PushPayload);
          sent += r.sent; add(r.byAthlete);
        } else await persistNotifications(p.rows as never, byAthlete, p.staffAlert ? { staffAlert: true } : undefined);
      });
    } catch (err) {
      console.error('[send-approval] a part of an approved send failed:', at.held.id, errorCode(err));
      // Nobody of it was sent to: the next run has it again.
      if (isPeopleNotRead(err)) { await saveHeld(db, at, { done: before.held.done ?? 0, from: undefined }); return; }
    }
    i = next;
  }
  await saveHeld(db, at, { from: undefined, state: 'sent', sentAt: new Date().toISOString(), sent });
}

/** What is kept to be sent. Only the keys: there are none on an ordinary minute. */
async function keptKeys(db: Db): Promise<string[]> {
  const { data, error } = await db.from('app_settings').select('key').like('key', `${BODY_PREFIX}%`);
  if (error) throw error;
  return ((data ?? []) as Array<{ key: string }>).map((r) => r.key);
}

/** Nobody answered in time, or nobody was asked and it is too old to go: not sent. One that was not on the owner's list yet gets there now, with its people; without them when a part of it is missing. */
async function closeUnsent(db: Db, r: HeldRow, now: number, why: { unread?: true } = {}): Promise<void> {
  const h = r.held, unseen = h.source === 'captured' && (!h.readyAt || h.state === 'approved');
  const people = unseen ? await countedOf(db, h).catch((err) => { if (err instanceof PartMissing) return {}; throw err; }) : {};
  await saveHeld(db, r, { state: 'expired', ...why, ...(unseen ? { ...people, readyAt: new Date(now).toISOString() } : {}) });
}
const countedOf = async (db: Db, h: Held) => {
  const { ids } = await readBodies(db, h.bodies ?? []);
  return counted(db, h.texts.map((t) => ({ ...t, ids: ids.get(t.hash) ?? [] })));
};

/** Of the captured sends: puts a settled one on the owner's list, sends an approved one, goes on with one that was cut. */
async function moveCaptured(db: Db, r: HeldRow, now: number, until: number): Promise<void> {
  const h = r.held;
  if (h.state === 'waiting' && !h.readyAt) {
    if (now - Date.parse(h.touchedAt) < SETTLED_MS) return;
    // An hour from now, not from the first part.
    await saveHeld(db, r, { ...(await countedOf(db, h)), readyAt: new Date(now).toISOString(), answerBy: new Date(now + ASK_AHEAD_MS).toISOString() });
  } else if ((h.state === 'approved' && now >= Date.parse(h.dueAt)) || (h.state === 'sending' && now - Date.parse(h.sendingAt ?? '') > CUT_MS)) {
    const over = now - Date.parse(h.decidedAt ?? h.dueAt) > FINISH_MS;
    if (over && h.state === 'approved' && !h.decidedAt) await closeUnsent(db, r, now); // nobody said yes to it, and nothing of it went
    else if (over) { console.error('[send-approval] not finished in time:', h.id, h.kind); await saveHeld(db, r, { state: 'cut' }); } else await release(db, r, until);
  }
}

/**
 * The switch is not read. What is too old to go or to be asked about, whether it is on or off, is closed as "not sent" already now, so it is on the
 * owner's list also while the switch stays unread. Everything else waits. Nothing is sent here and nobody is asked. Throws when it is not read.
 */
async function closeUnread(db: Db, now: number, until: number): Promise<void> {
  const kept = await keptKeys(db);
  if (!kept.length || Date.now() >= until) return;
  await takeUnasked(db, await readHeld(db, now), kept, null, now);
  for (const r of await readHeld(db, now)) {
    const h = r.held;
    if (Date.now() >= until) return;
    if (h.source !== 'captured' || !h.bodies?.some((k) => kept.includes(k))) continue;
    const old = isLate(h, now) ? !h.readyAt : h.state === 'approved' && !h.decidedAt && now - Date.parse(h.dueAt) > FINISH_MS;
    if (old) await closeUnsent(db, r, now, { unread: true }).catch((err) => console.error('[send-approval]', h.id, errorCode(err)));
  }
}

/**
 * Null = the switch is off. `held`: the questions as they stand now, for the rows that are due; null = not read, so every group row waits.
 * The list is read once, and again only after something was written.
 */
export async function runSendApprovals(db: Db, now = Date.now(), until = now + 25_000): Promise<{ held: HeldRow[] | null } | null> {
  let on: boolean;
  try { on = await sendApprovalOn(); } catch (err) {
    console.error('[send-approval] not read, so group sends wait:', errorCode(err));
    await closeUnread(db, now, until).catch((e) => console.error('[send-approval] what is too old was not closed:', errorCode(e)));
    return { held: null };
  }
  try {
    const kept = await keptKeys(db).catch((err) => { console.error('[send-approval] what is kept was not read:', errorCode(err)); return [] as string[]; });
    if (!on && !kept.length) return null;
    let at = heldWrites(), held = await readHeld(db, now);
    const fresh = async () => { if (heldWrites() !== at) { at = heldWrites(); held = await readHeld(db, now); } return held; };
    if (kept.length) await dropLeft(db, held, kept);
    if (kept.length) await takeUnasked(db, held, kept, on, now);
    if (!on) {
      // Nobody has to be asked: what was not asked about, or approved before, goes now.
      for (const r of await fresh()) if (r.held.bodies?.some((k) => kept.includes(k))) await (isLate(r.held, now) ? closeUnsent(db, r, now) : moveCaptured(db, r, now, until)).catch((err) => console.error('[send-approval]', r.held.id, errorCode(err)));
      return null;
    }
    await askRows(db, await fresh(), now).catch((err) => console.error('[send-approval] rows not read, so they wait:', errorCode(err)));
    for (const r of await fresh()) {
      const h = r.held;
      try {
        if (h.source === 'captured' && !isLate(h, now)) await moveCaptured(db, r, now, until);
        else if (isLate(h, now)) await closeUnsent(db, r, now);
        else if (h.state === 'sending' && now - Date.parse(h.sendingAt ?? '') > FINISH_MS) await saveHeld(db, r, { state: 'cut' });
      } catch (err) { console.error('[send-approval]', h.id, errorCode(err)); }
    }
    for (const r of await fresh()) {
      const h = r.held;
      if (h.state !== 'waiting' || !h.readyAt || h.askedAt || h.askTries >= ASK_TRIES || isLate(h, now)) continue;
      // Counted first: two runs at once ask once.
      const mine = await saveHeld(db, r, { askTries: h.askTries + 1 }).catch(() => null);
      if (mine && (await askOwner(db, h))) await saveHeld(db, mine, { askedAt: new Date().toISOString() }).catch(() => null);
    }
    return { held: await fresh() };
  } catch (err) {
    console.error('[send-approval] not read, so group sends wait:', errorCode(err));
    return on ? { held: null } : null;
  }
}

// ── what the screen gets ──
export interface SendApprovalItem {
  id: string; version: string; state: 'waiting' | 'approved' | 'sending' | 'sent' | 'stopped' | 'expired';
  label: string; title: string; text: string;
  /** What English readers get, and the words of a locked phone while push_neutral_text is on: only where they are other words. */
  titleEn: string | null; bodyEn: string | null; lockScreen: string | null; lockScreenEn: string | null;
  dueAt: string | null; answerBy: string;
  audience: { total: number; roles: Array<{ key: 'runner' | 'academy' | 'staff'; count: number }> };
  decidedAt: string | null; sentAt: string | null; sentCount: number | null;
  /** The server stopped in the middle of sending: for this many it is not known whether it reached them, and they are not sent to again. Not there = none. */
  notKnown?: number;
  /** Did the question reach a phone of the owner's. `reason`: why it was not sent (`not_read`: whether it needs an approval could not be read, for too long). */
  asked: boolean; reason: 'no_answer' | 'not_asked' | 'not_read' | 'replaced' | 'unfinished' | null; decidedBy: string | null; kind: string;
  /** The total is what is known now: the people are picked when it is sent, by the rule that was approved. False = a fixed list. */
  countMayGrow: boolean;
}
export function itemOf(h: Held, now = Date.now()): SendApprovalItem {
  const expired = h.state === 'expired' || h.state === 'changed' || isLate(h, now);
  const state = expired ? 'expired' : h.state === 'cut' ? 'sent' : h.state as SendApprovalItem['state'];
  return {
    id: h.id, version: h.version, state, label: pushKindName(h.kind, null) ?? h.kind, ...textOf(h),
    // A captured send has no time of its own: it goes once approved.
    dueAt: h.source === 'captured' ? null : h.dueAt, answerBy: h.answerBy,
    audience: { total: h.people, roles: (['runner', 'academy', 'staff'] as const).flatMap((key) => (h.roles[key] ? [{ key, count: h.roles[key]! }] : [])) },
    decidedAt: h.decidedAt, sentAt: h.sentAt, sentCount: h.sent, ...(h.notKnown ? { notKnown: h.notKnown } : {}),
    asked: !!h.askedAt, reason: h.state === 'changed' ? 'replaced' : h.state === 'cut' ? 'unfinished' : expired ? (h.askedAt ? 'no_answer' : h.unread ? 'not_read' : 'not_asked') : null,
    decidedBy: h.decidedBy, kind: h.kind, countMayGrow: (h.source !== 'captured' || !!h.mayGrow) && (state === 'waiting' || state === 'approved'),
  };
}
/** Waiting first, by the time to answer; then the last three days, newest first. */
export const itemsOf = (rows: HeldRow[], now = Date.now()): SendApprovalItem[] => {
  const items = rows.filter((r) => r.held.readyAt && r.held.state !== 'changed').sort((a, b) => b.held.createdAt.localeCompare(a.held.createdAt)).map((r) => itemOf(r.held, now));
  return [...items.filter((i) => i.state === 'waiting').sort((a, b) => a.answerBy.localeCompare(b.answerBy)), ...items.filter((i) => i.state !== 'waiting')];
};
