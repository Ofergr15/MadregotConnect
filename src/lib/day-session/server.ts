import { createServerClient } from '@/lib/supabase/server';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { COACH_ID } from '@/lib/constants';
import { CLUB_ACCOUNT_ROLE } from '@/lib/notifications/prefs';
import { localesForAthletes, subscriptionsForAthletes } from '@/lib/push';
import { withSendName } from '@/lib/notifications/send-approval';
import { legacyPush } from '@/lib/notifications/legacy-transport';
import { sendNotification } from '@/lib/notifications/send';
import { errorCode } from '@/lib/errors/swallowed';
import { aboutSession, LATE_KIND } from './stands';
import { callOff, saidAbout, withHeldNote, withOneRecipient, type HeldNote } from '@/lib/notifications/send-approval';
import { unifiedSendersOn } from '@/lib/notifications/unified-flag';
import { DEFAULT_NOTIFICATION_LOCALE, type NotificationLocale } from '@/lib/notifications/locale';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { DAY_SESSION_FOR_ALL } from './flag';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { haveSecond } from './second';
import { whoOfTheseSees } from './who-sees';
import { defaultPushCopy, fromRow, latePushCopy, type DaySession, type LateNotice } from './model';

// The day session's reads and writes (migration 150). Every function answers
// `{ setup: false }` rather than throwing while the table has not been pasted, so the form
// can say so and the feed stays quiet.

type Db = ReturnType<typeof createServerClient>;
const COLS = 'id, session_date, start_time, place, title, quick_text, steps, pack_paces, nutrition, published_at, notify, notified_at, created_by, updated_by, updated_at';
// Columns added after migration 150: "הערות לאימון" (151) and "אימון איכות" (153). Until
// one is pasted every read and write retries without it, so the form and the feed work and
// that field is simply not kept.
// b23's late notice (213) rides the same way.
const OPTIONAL = ['description', 'quality', 'late_minutes', 'late_note', 'late_at'] as const;
const colsWithout = (skip: ReadonlySet<string>) => [COLS, ...OPTIONAL.filter((c) => !skip.has(c))].join(', ');
const missingOf = (error: unknown) => OPTIONAL.find((c) => isMissingColumn(error, c)) ?? null;

/** Runs `go` with the optional columns, dropping each one the table says it lacks. */
async function withOptional<T extends { error: unknown }>(go: (cols: string, skip: ReadonlySet<string>) => PromiseLike<T>): Promise<T> {
  const skip = new Set<string>();
  for (;;) {
    const res = await go(colsWithout(skip), skip);
    const missing = res.error ? missingOf(res.error) : null;
    if (!missing || skip.has(missing)) return res;
    skip.add(missing);
  }
}

async function withNames(db: Db, rows: Record<string, unknown>[]): Promise<DaySession[]> {
  const ids = [...new Set(rows.map((r) => (r.updated_by || r.created_by) as string | null).filter(Boolean))] as string[];
  const names = new Map<string, string>();
  if (ids.length) {
    const { data } = await db.from('athletes').select('id, name').in('id', ids);
    for (const a of (data || []) as Array<{ id: string; name: string | null }>) names.set(a.id, a.name || '');
  }
  return rows.map((r) => ({ ...fromRow(r), byName: names.get(((r.updated_by || r.created_by) as string) || '') || null }));
}

/** The date's row, published or not — the form. */
export async function readDaySession(date: string): Promise<{ setup: boolean; session: DaySession | null }> {
  const db = createServerClient();
  const { data, error } = await withOptional((cols) => db.from('day_sessions').select(cols).eq('session_date', date).maybeSingle());
  if (error) {
    if (isMissingTable(error)) return { setup: false, session: null };
    throw error;
  }
  if (!data) return { setup: true, session: null };
  return { setup: true, session: (await withNames(db, [data as unknown as Record<string, unknown>]))[0] };
}

/** Today's and tomorrow's published rows — the feed (isOnFeed decides the hour). */
export async function readUpcoming(now: Date = new Date()): Promise<{ setup: boolean; sessions: DaySession[] }> {
  const today = israelToday(now);
  const db = createServerClient();
  const { data, error } = await withOptional((cols) => db.from('day_sessions').select(cols)
    .gte('session_date', today)
    .lte('session_date', addDaysToDateStr(today, 1))
    .not('published_at', 'is', null)
    .order('session_date', { ascending: true }));
  if (error) {
    if (isMissingTable(error)) return { setup: false, sessions: [] };
    throw error;
  }
  return { setup: true, sessions: await withNames(db, (data || []) as unknown as Record<string, unknown>[]) };
}

/** Every row from today on, published or not — the coach's list (mockups/day-session-manage). */
export async function readFromToday(now: Date = new Date()): Promise<{ setup: boolean; sessions: DaySession[] }> {
  const db = createServerClient();
  const { data, error } = await withOptional((cols) => db.from('day_sessions').select(cols)
    .gte('session_date', israelToday(now))
    .order('session_date', { ascending: true })
    .limit(30));
  if (error) {
    if (isMissingTable(error)) return { setup: false, sessions: [] };
    throw error;
  }
  return { setup: true, sessions: await withNames(db, (data || []) as unknown as Record<string, unknown>[]) };
}

/**
 * Insert or update the date's row. `null` = the table is not there yet.
 *
 * `was` = the row's `updatedAt` as read a moment ago, null for no row: written only while that is
 * still what stands, 'changed' otherwise. Without it the date's row is replaced whatever it holds.
 */
export async function saveDaySession(row: Record<string, unknown>): Promise<DaySession | null>;
export async function saveDaySession(row: Record<string, unknown>, was: string | null | undefined): Promise<DaySession | null | 'changed'>;
export async function saveDaySession(row: Record<string, unknown>, was?: string | null): Promise<DaySession | null | 'changed'> {
  const db = createServerClient();
  const { data, error } = await withOptional((cols, skip) => {
    const r = Object.fromEntries(Object.entries(row).filter(([k]) => !skip.has(k)));
    const write = { ...r, updated_at: new Date().toISOString() };
    if (was === undefined) return db.from('day_sessions').upsert(write, { onConflict: 'session_date' }).select(cols).single();
    if (was === null) return db.from('day_sessions').insert(write).select(cols).single();
    return db.from('day_sessions').update(write).eq('session_date', row.session_date).eq('updated_at', was).select(cols).maybeSingle();
  });
  if (error) {
    if (isMissingTable(error)) return null;
    if (was === null && (error as { code?: string }).code === '23505') return 'changed';
    throw error;
  }
  if (!data) return 'changed';
  return fromRow(data as unknown as Record<string, unknown>);
}

/**
 * Delete the date's row (Ofer, 2026-10-18: a session published for the wrong day). Gone from
 * the feed and the form at once; the push already sent cannot be taken back. `false` = there
 * was no row, `null` = the table is not there yet.
 */
export async function deleteDaySession(date: string): Promise<boolean | null> {
  const db = createServerClient();
  const { data, error } = await db.from('day_sessions').delete().eq('session_date', date).select('id');
  if (error) {
    if (isMissingTable(error)) return null;
    throw error;
  }
  return (data || []).length > 0;
}

/** The waits before each try to clear a mark that may have been saved: about two seconds in all. A database that hangs costs
 *  CLEAR_TIMEOUT_MS a try, and no try starts later than CLEAR_WITHIN_MS after the first: the publish waits 20 seconds for it at most. */
const CLEAR_AFTER_MS = [0, 200, 600, 1_200];
const CLEAR_TIMEOUT_MS = 5_000;
const CLEAR_WITHIN_MS = 15_000;

/** The push's claim: true only for the one call that set notified_at. A failed write throws: it is not "somebody else sent it",
 *  and it may have been saved all the same, so it is cleared (this call's own time only): publishing again really sends. A database that is away for longer than
 *  the tries above can still keep the mark: nothing in the row tells "marked" from "sent", so it is never sent again on a guess. */
export async function claimNotify(id: string): Promise<boolean> {
  const db = createServerClient();
  const at = new Date().toISOString();
  const { data, error } = await db.from('day_sessions')
    .update({ notified_at: at })
    .eq('id', id)
    .is('notified_at', null)
    .not('published_at', 'is', null)
    .select('id');
  if (error) {
    const quick = createServerClient({ timeoutMs: CLEAR_TIMEOUT_MS });
    const start = Date.now();
    let cleared = false;
    let answered = false; // the last try was answered: there was no such mark to clear
    for (const wait of CLEAR_AFTER_MS) { // more than once: a time that stays would stop the push for good
      if (wait) await new Promise((done) => setTimeout(done, wait));
      if (Date.now() - start > CLEAR_WITHIN_MS) break;
      answered = false;
      try {
        const undo = await quick.from('day_sessions').update({ notified_at: null }).eq('id', id).eq('notified_at', at).select('id');
        // No row: the mark was not saved, or not yet. Only a row that came back is a mark that was cleared.
        if (!undo.error && undo.data?.length) { cleared = true; break; }
        answered = !undo.error;
      } catch { /* once more */ }
    }
    if (!cleared) console.error(`[day-session] ${id}: the mark ${at} ${answered ? 'was not found: never saved, or cleared by a try whose answer was lost; if it is saved later it stays' : 'may have stayed'} with nobody told`);
    throw error;
  }
  return (data || []).length > 0;
}

/**
 * Who hears about it. Flag off: the super user who published it, nobody else — the card is
 * his alone, so a push to the club would point everybody at a card they cannot see. Flag
 * on: every active member of the club (not the club's own account) who can see the session of `date` (./who-sees).
 * Throws when who can see it was not read.
 */
export async function daySessionRecipients(callerAthleteId: string | null, date: string, forAll = DAY_SESSION_FOR_ALL): Promise<string[]> {
  if (!forAll) return callerAthleteId ? [callerAthleteId] : [];
  const db = createServerClient();
  // Not read is not "nobody in the club": it throws.
  const members = await fetchAllRows<{ id: string }>((from, to) => db.from('athletes').select('id')
    .eq('coach_id', COACH_ID)
    .eq('status', 'active')
    .or(`role.is.null,role.neq.${CLUB_ACCOUNT_ROLE}`)
    .order('id').range(from, to));
  return whoOfTheseSees(db, members.map((a) => a.id), date);
}

type Devices = Awaited<ReturnType<typeof subscriptionsForAthletes>>;

/** Their devices, read before the push is claimed: not read throws, while the push can still be tried again. */
export async function daySessionDevices(recipients: string[]): Promise<Devices> {
  return subscriptionsForAthletes(recipients, { orThrow: true });
}

/** The coach's text when he wrote one, else the default (lib/day-session/model.ts). */
export function daySessionCopy(
  locale: NotificationLocale,
  s: Pick<DaySession, 'date' | 'steps' | 'startTime' | 'place' | 'nutrition'>,
  today: string,
  own?: { title: string | null; body: string | null },
): { title: string; body: string } {
  const d = defaultPushCopy(s, today, locale === 'en' ? 'en' : 'he');
  return { title: own?.title || d.title, body: own?.body || d.body };
}

/** Does the session's own message wait for an approval? Not read = no. */
export const daySessionMessageWaits = async (date: string): Promise<boolean> => (await daySessionMessage(date)) === 'waits';
/** Of a session marked as told at `notifiedAt`: does its message still wait, or was it refused, not answered or called off, so that nobody has it? Null = it went, or not read. */
export const daySessionMessage = (date: string, notifiedAt: string | null = null) => saidAbout(createServerClient(), 'day_session', aboutSession(date), notifiedAt);
/** The session was deleted or taken down: no question about it goes out any more. True = its own message was one, so nobody has it. Never throws:
 *  what could not be called off here is checked once more before it is sent (./stands). */
export async function callOffSession(date: string): Promise<boolean> {
  try { return (await callOff(createServerClient(), aboutSession(date))).has('day_session'); } catch (err) {
    console.error('[day-session] the messages that wait were not called off, they are checked again before they go:', date, errorCode(err));
    return false;
  }
}

/** The "coach is late" notice was taken back, or another took its place: its question goes, and the session's own stays as it is. Never throws, as above. */
export async function callOffLate(date: string): Promise<void> {
  await callOff(createServerClient(), aboutSession(date), LATE_KIND).catch((err: unknown) => { console.error('[day-session/late] the notice that waits was not called off, it is checked again before it goes:', date, errorCode(err)); });
}

/** `send` with what became of its message: it goes, it waits for an approval, or it could not be put to the owner and is not sent. To one person it goes at once. */
export async function tellOfSession<T>(date: string, people: number, note: HeldNote, send: () => Promise<T>): Promise<T> {
  return withHeldNote(aboutSession(date), note, () => (people === 1 ? withOneRecipient(send) : send()));
}

/** Nobody has its message and it does not wait. The mark goes, so that publishing again sends it. `at`: that mark only. True = it went. Never throws. */
export async function unmarkNotified(id: string, at?: string | null): Promise<boolean> {
  const q = createServerClient().from('day_sessions').update({ notified_at: null }).eq('id', id);
  const { data, error } = await (at ? q.eq('notified_at', at) : q).select('id').then((r) => r, (err: unknown) => ({ data: null, error: err }));
  if (error) console.error(`[day-session] ${id}: marked as told, and nobody was`);
  return !!data?.length;
}

/** The push + the inbox row, through the club's usual fan-out. Returns devices reached. */
export async function sendDaySessionPush(s: DaySession, recipients: string[], now: Date = new Date(), own?: { title: string | null; body: string | null }, devices?: Devices): Promise<number> {
  if (!recipients.length) return 0;
  const today = israelToday(now);
  const url = '/feed';
  const subs = devices ?? await subscriptionsForAthletes(recipients);
  const push = (locale: NotificationLocale) => ({
    ...daySessionCopy(locale, s, today, own),
    url,
    tag: `day-session:${s.date}`,
    category: 'program' as const,
  });
  const inboxRows = async () => {
    const locales = await localesForAthletes(recipients);
    return recipients.map((athleteId) => ({
      athleteId,
      kind: 'day_session',
      ...daySessionCopy(locales.get(athleteId) ?? DEFAULT_NOTIFICATION_LOCALE, s, today, own),
      url,
    }));
  };
  // notif_unified_senders (d0112): push to whoever has a device, an inbox row for every recipient.
  if (await unifiedSendersOn()) {
    return (await sendNotification('day_session', { devices: subs }, { push, skipEmptyPush: true, inbox: { rows: inboxRows } })).sent;
  }
  let sent = 0;
  let byAthlete: Record<string, number> = {};
  if (subs.length) {
    const r = await withSendName('day_session', () => legacyPush.localized(subs, push));
    sent = r.sent;
    byAthlete = r.byAthlete;
  }
  await legacyPush.persist(await inboxRows(), byAthlete);
  return sent;
}

// ── b23 "coach is late" ────────────────────────────────────────────────────────────────

/**
 * Write (or clear, with null) the date's late notice. `'not_set_up'` = migration 213 (or
 * 150) is not pasted; `null` = no session on that date.
 */
export async function setLate(date: string, late: LateNotice | null): Promise<DaySession | null | 'not_set_up'> {
  const db = createServerClient();
  const { data, error } = await db.from('day_sessions')
    .update({
      late_minutes: late?.minutes ?? null,
      late_note: late?.note ?? null,
      late_at: late?.at ?? null,
    })
    .eq('session_date', date)
    .select('*');
  if (error) {
    if (isMissingTable(error) || isMissingColumn(error)) return 'not_set_up';
    throw error;
  }
  const row = (data || [])[0] as Record<string, unknown> | undefined;
  return row ? fromRow(row) : null;
}

/**
 * Who hears about the late notice: the RSVPs ONLY — athletes who said "coming"
 * (workout_attendance.attending = true) to that date. Keyed the way attendance is: the
 * Sunday plan week + day of week (migration 029), never the Monday activity week.
 * Not whose session is the date's second one: the notice is about the first (./second.ts; not read throws).
 */
export async function lateRecipients(date: string): Promise<string[]> {
  const db = createServerClient();
  const weekStart = planWeekStartOf(date);
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
  const { data, error } = await db.from('workout_attendance')
    .select('athlete_id')
    .eq('week_start_date', weekStart)
    .eq('day_of_week', dow)
    .eq('attending', true);
  if (error) throw error;
  const coming = [...new Set(((data || []) as Array<{ athlete_id: string }>).map((r) => r.athlete_id))];
  const second = await haveSecond(db, coming, date);
  return second.size ? coming.filter((id) => !second.has(id)) : coming;
}

/** Push + inbox row, kind `day_session_late`. Returns devices reached. While it waits for an approval it is tied to its session, and `note` says so. */
export async function sendLatePush(s: DaySession, late: LateNotice, recipients: string[], note: HeldNote = { waits: false, lost: false }): Promise<number> {
  return withHeldNote(aboutSession(s.date), note, () => pushLate(s, late, recipients));
}
async function pushLate(s: DaySession, late: LateNotice, recipients: string[]): Promise<number> {
  if (!recipients.length) return 0;
  const url = '/feed';
  const copy = (locale: NotificationLocale) => latePushCopy(late, s, locale === 'en' ? 'en' : 'he');
  const subs = await subscriptionsForAthletes(recipients);
  // One tag per date: a replacing notice replaces the banner too.
  const push = (locale: NotificationLocale) => ({ ...copy(locale), url, tag: `day-session-late:${s.date}`, category: 'workouts' as const });
  const inboxRows = async () => {
    const locales = await localesForAthletes(recipients);
    return recipients.map((athleteId) => ({ athleteId, kind: 'day_session_late', ...copy(locales.get(athleteId) ?? DEFAULT_NOTIFICATION_LOCALE), url }));
  };
  // notif_unified_senders (d0112). A replacing notice is a legitimate repeat: no dedup.
  if (await unifiedSendersOn()) {
    return (await sendNotification('day_session_late', { devices: subs }, { push, skipEmptyPush: true, inbox: { rows: inboxRows } })).sent;
  }
  let sent = 0;
  let byAthlete: Record<string, number> = {};
  if (subs.length) {
    const r = await withSendName('day_session_late', () => legacyPush.localized(subs, push));
    sent = r.sent;
    byAthlete = r.byAthlete;
  }
  await legacyPush.persist(await inboxRows(), byAthlete);
  return sent;
}
