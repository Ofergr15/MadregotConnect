// ── "לא טופל" — the reads and the evening reminder (T120) ────────────────────
// Pure rules in ./ask-coach-unhandled.ts. Everything here is best-effort: a Stream outage
// lists nothing and reminds nobody, it never throws into the cron tick.

import type { SupabaseClient } from '@supabase/supabase-js';
import { COACH_ID } from '@/lib/constants';
import { enablementRows, readEnablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { getStreamServerClient, CHANNEL_TYPE } from '@/lib/stream/server';
import { notifyAthlete } from '@/lib/push';
import { packLeaderIds } from '@/lib/packs/server';
import { firedTags, readIn } from '@/lib/cron/tick-batch';
import { membershipFor } from '@/lib/auth/membership';
import { heldRoles, holdsStaffRole } from '@/lib/auth/roles';
import { u21Among } from './u21';
import type { TickLedger } from '@/lib/cron/tick-ledger';
import { askCoachUnhandledLeaderCopy, askCoachUnhandledStaffCopy } from '@/lib/notifications/copy';
import { israelNow, israelToday } from '@/lib/utils';
import { academyThreadUrl } from './deep-links';
import { coverersByTrainee, type CoverTo } from './coach-cover-server';
import { coachIdsForWrite } from './trainee-coaches';
import { teammateHref } from '@/lib/athletes/profile-link';
import { errorCode } from '@/lib/errors/swallowed';
import { academyChannelId, snapshotFromMessages, type ThreadSnapshot } from './thread';
import {
  ASK_COACH_LEADER_REMINDER_HOURS, ASK_COACH_REMINDER_HOURS_KEY, ASK_COACH_UNHANDLED_KIND,
  closedKey, dueForFirstStep, dueForSecondStep, eveningTag, isClosed, parseReminderHours, REMINDER_EVENING, reminderTag, unhandledList,
  type UnhandledAskCoach,
} from './ask-coach-unhandled';
import { isRosterTrainee } from './report';

export const UNHANDLED_FEATURE = 'ask_coach_unhandled' as const;

/** Only the newest message per side decides — same window as the inbox. */
const MESSAGE_WINDOW = 20;
/** Stream caps queryChannels at 30 per call. */
const CHANNEL_PAGE = 30;

/** Row 99: a coach may close a question without an answer. Off = nothing is read, hidden or offered. */
export const CLOSE_FEATURE = 'ask_coach_close' as const;

/** Null = the switch was not read, which is not "off": a closed question must not come back as if nobody had closed it. */
export async function closeEnabled(db: SupabaseClient): Promise<boolean | null> {
  const { rows, failed } = await readEnablementRows([CLOSE_FEATURE], db);
  if (failed) { console.error('[ask-coach-unhandled] the switch of closing was not read'); return null; }
  return resolveClubScope(CLOSE_FEATURE, rows ?? []);
}

/** Keys per request: they travel in the address. */
const CLOSED_PAGE = 40;
/** What was closed, by trainee. Null = not read. */
async function closedQuestions(db: SupabaseClient, athleteIds: string[]): Promise<Map<string, string | null> | null> {
  const out = new Map<string, string | null>();
  for (let i = 0; i < athleteIds.length; i += CLOSED_PAGE) {
    const { data, error } = await db.from('app_settings').select('key, value').in('key', athleteIds.slice(i, i + CLOSED_PAGE).map(closedKey));
    if (error) { console.error('[ask-coach-unhandled] closed questions not read:', errorCode(error)); return null; }
    for (const r of (data ?? []) as Array<{ key: string; value: string | null }>) out.set(r.key, r.value);
  }
  return out;
}

export async function unhandledEnabled(db: SupabaseClient): Promise<boolean> {
  const rows = await enablementRows(UNHANDLED_FEATURE, db);
  return resolveClubScope(UNHANDLED_FEATURE, rows ?? []);
}

/**
 * The staff-set reminder hours (G8, app_settings `ask_coach_unhandled_hours`). Best-effort: no row,
 * a bad value or a failed read → the default 12, with `isDefault: true` (`unread` too when the read failed). Never throws.
 */
export async function readReminderHours(db: SupabaseClient): Promise<{ hours: number; isDefault: boolean; unread?: true }> {
  try {
    const { data, error } = await db.from('app_settings').select('value').eq('key', ASK_COACH_REMINDER_HOURS_KEY).maybeSingle();
    if (error) throw error;
    const hours = parseReminderHours((data as { value: string | null } | null)?.value ?? null);
    return hours == null ? { hours: ASK_COACH_LEADER_REMINDER_HOURS, isDefault: true } : { hours, isDefault: false };
  } catch (err) {
    console.error('[ask-coach-unhandled] reminder hours unreadable, using the default:', errorCode(err));
    return { hours: ASK_COACH_LEADER_REMINDER_HOURS, isDefault: true, unread: true };
  }
}

export interface UnhandledRow extends UnhandledAskCoach { groupId: string | null }

/**
 * Every academy trainee's thread where the trainee spoke last, longest-waiting first.
 * `onlyIds` narrows to a coach's own trainees. `degraded` = the trainees or Stream could not be read.
 * A question a coach closed (row 99) is not in it. `closedUnread` = that, or its switch, could not be read, so every question is in it:
 * better one too many in the list than one nobody sees.
 */
export async function loadUnhandled(
  db: SupabaseClient,
  opts: { nowMs?: number; onlyIds?: string[] | null } = {},
): Promise<{ rows: UnhandledRow[]; degraded: boolean; closedUnread?: true }> {
  const all = await loadUnanswered(db, opts);
  if (!all.rows.length) return all;
  const on = await closeEnabled(db);
  if (on === false) return all;
  if (on === null) return { ...all, closedUnread: true };
  const closed = await closedQuestions(db, all.rows.map((r) => r.athleteId));
  if (!closed) return { ...all, closedUnread: true };
  return { ...all, rows: all.rows.filter((r) => !isClosed(r, closed.get(closedKey(r.athleteId)))) };
}

/** The same list with the closed ones still in it. */
export async function loadUnanswered(
  db: SupabaseClient,
  opts: { nowMs?: number; onlyIds?: string[] | null } = {},
): Promise<{ rows: UnhandledRow[]; degraded: boolean }> {
  const { data, error } = await db.from('athletes')
    .select('id, name, is_academy, approved, status, group_id')
    .eq('coach_id', COACH_ID);
  // Not read is not "nobody is waiting".
  if (error) { console.error('[ask-coach-unhandled] trainees not read:', errorCode(error)); return { rows: [], degraded: true }; }
  const only = opts.onlyIds ? new Set(opts.onlyIds) : null;
  const roster = ((data || []) as Array<{ id: string; name: string | null; is_academy: boolean | null; approved: boolean | null; status: string | null; group_id: string | null }>)
    .filter((a) => isRosterTrainee(a) && (!only || only.has(a.id)));
  if (!roster.length) return { rows: [], degraded: false };

  const byChannel = new Map(roster.map((a) => [academyChannelId(a.id), a]));
  const snapshots: ThreadSnapshot[] = [];
  try {
    const stream = getStreamServerClient();
    const ids = [...byChannel.keys()];
    for (let i = 0; i < ids.length; i += CHANNEL_PAGE) {
      const channels = await stream.queryChannels(
        { type: CHANNEL_TYPE, id: { $in: ids.slice(i, i + CHANNEL_PAGE) } },
        [{ last_message_at: -1 }],
        // No user_id: a server read touches nobody's read state.
        { limit: CHANNEL_PAGE, message_limit: MESSAGE_WINDOW, state: true, watch: false, presence: false },
      );
      for (const ch of channels) {
        const a = ch.id ? byChannel.get(ch.id) : undefined;
        if (a) snapshots.push(snapshotFromMessages(a.id, a.name || a.id, ch.state.messages ?? [], 0));
      }
    }
  } catch (err) {
    console.error('[ask-coach-unhandled] Stream unavailable:', errorCode(err));
    return { rows: [], degraded: true };
  }

  const groupOf = new Map(roster.map((a) => [a.id, a.group_id]));
  const rows = unhandledList(snapshots, opts.nowMs ?? Date.now())
    .map((u) => ({ ...u, groupId: groupOf.get(u.athleteId) ?? null }));
  return { rows, degraded: false };
}

/** `claimFired` saves the row and says whether it was saved: a push goes out only after a yes, or every tick would send it again. */
type Ledger = Pick<TickLedger, 'already' | 'claimFired' | 'releaseFired' | 'markFired'>;

type Person = { id: string; role: string | null; extra_roles: string[] | null; is_super_user: boolean | null; approved: boolean | null; status: string | null };
const GONE = ['removed', 'inactive', 'disconnected', 'paused'];

/** Which of these are under 21: marked, or holding the u21 role. THROWS on a read that failed. */
export async function under21(db: SupabaseClient, ids: string[]): Promise<Set<string>> {
  const all = [...new Set(ids)];
  const out = new Set<string>();
  for (let i = 0; i < all.length; i += CLOSED_PAGE) for (const id of await u21Among(db, all.slice(i, i + CLOSED_PAGE))) out.add(id);
  return out;
}

/** Of these ids, who may be told at all: `staff`, or a `member`. Only people who are in the club now, and nobody under 21. THROWS on a read that failed. */
export async function inTheClub(db: SupabaseClient, ids: string[]): Promise<Map<string, 'staff' | 'member'>> {
  const rows = await readIn<Person>('who is reminded', ids, (chunk, from, to) => db.from('athletes')
    .select('id, role, extra_roles, is_super_user, approved, status').in('id', chunk).order('id').range(from, to), { orThrow: true });
  const young = await under21(db, ids);
  const out = new Map<string, 'staff' | 'member'>();
  for (const r of rows) {
    const staff = r.is_super_user === true || holdsStaffRole(heldRoles(r.role, r.extra_roles));
    if (young.has(r.id) || r.approved === false || GONE.includes(r.status ?? '') || membershipFor(r, staff) !== 'active') continue;
    out.set(r.id, staff ? 'staff' : 'member');
  }
  return out;
}

/** The Israel day each of these reminders was saved. THROWS on a read that failed. */
async function toldOn(db: SupabaseClient, tags: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  // In small pages: a tag is some 140 characters of the address.
  for (let i = 0; i < tags.length; i += CLOSED_PAGE) {
    const rows = await readIn<{ url: string; last_sent_at: string | null }>('who was reminded', tags.slice(i, i + CLOSED_PAGE).map((t) => `#ledger:${t}`),
      (chunk, from, to) => db.from('scheduled_notifications').select('url, last_sent_at').eq('kind', 'training_before').eq('status', 'sent')
        .in('url', chunk).order('id').range(from, to), { orThrow: true });
    for (const r of rows) out.set(r.url.slice('#ledger:'.length), israelToday(new Date(r.last_sent_at ?? NaN)));
  }
  return out;
}

/** One question and who hears about it this evening: `staff` = its coaches, who can open the thread; a leader only the trainee's profile. */
interface Hears { u: UnhandledRow; staff: boolean; ids: string[]; /** Who of them hears only by a cover, to which day. */ covers?: CoverTo }

/**
 * Who hears about each question. Nobody but the trainee's coaches, whoever covers for one, and the leaders of their pack is ever in the answer.
 * A coach counts while they are paired with the trainee, staff, and in the club.
 *   1. While the first step is open: its coaches, until each of them was reminded of it.
 *   2. From hours + 24: the leaders, when at least one coach was reminded of it and none of them today. A coach who was not
 *      reminded of it (added late, or the push failed) comes before the leaders only while the first step is open. After it
 *      they are not reminded of this question, and the leaders do not wait for them.
 *   No coach who counts: the leaders at the first step. No leader either: nobody, it stays in the staff's list.
 * A list that was not read is nobody this time, never the next step: nothing is saved for it, and the next tick asks again.
 */
async function whoHears(db: SupabaseClient, rows: UnhandledRow[], hours: number, day: string): Promise<Hears[]> {
  const second = (u: UnhandledRow) => dueForSecondStep(u, hours);
  const due = rows.filter((u) => dueForFirstStep(u, hours) || second(u));
  if (!due.length) return [];
  const young = await under21(db, due.map((u) => u.athleteId));

  const paired: Array<{ u: UnhandledRow; coaches: string[] }> = [];
  for (const u of due) {
    const coaches = await coachIdsForWrite(db, u.athleteId); // null = not read, which is not "no coach"
    if (coaches) paired.push({ u, coaches: coaches.filter((id) => id !== u.athleteId) });
    else console.error('[ask-coach-unhandled] coaches not read');
  }
  // Whoever covers today is reminded beside the coach, and counts as one of them: of a question from before their days, not.
  const covering = await coverersByTrainee(db, new Map(paired.map((p) => [p.u.athleteId, p.coaches])), (id) => paired.find((p) => p.u.athleteId === id)?.u.askedAt);
  for (const p of paired) p.coaches = [...p.coaches, ...(covering.get(p.u.athleteId)?.keys() ?? [])];
  const inClub = await inTheClub(db, paired.flatMap((p) => p.coaches));
  for (const p of paired) p.coaches = p.coaches.filter((id) => inClub.get(id) === 'staff');
  const told = await toldOn(db, paired.filter((p) => second(p.u)).flatMap((p) => p.coaches.map((id) => reminderTag(id, p.u))));

  const out: Hears[] = [];
  const toLeaders: UnhandledRow[] = [];
  for (const { u, coaches } of paired) {
    const first = dueForFirstStep(u, hours);
    if (!coaches.length) { if (first) toLeaders.push(u); continue; }
    const days = coaches.map((id) => told.get(reminderTag(id, u)));
    // A coach who has not heard of it yet comes before the leader, as long as the first step is open.
    if (first && (!second(u) || days.includes(undefined))) { out.push({ u, staff: true, ids: coaches, covers: covering.get(u.athleteId) }); continue; }
    const on = days.filter((d): d is string => !!d);
    if (on.length && on.every((d) => d < day)) toLeaders.push(u);
  }

  const leadersOf = new Map<string, string[]>();
  for (const pack of new Set(toLeaders.map((u) => u.groupId))) {
    if (!pack) continue;
    try { leadersOf.set(pack, await packLeaderIds(db, pack, { strict: true })); } catch (err) { console.error('[ask-coach-unhandled] pack leaders not read:', errorCode(err)); }
  }
  const leaders = await inTheClub(db, [...leadersOf.values()].flat());
  for (const u of toLeaders) {
    // Under 21: a runner who leads a pack never hears of them, a leader who is staff may (lib/youth/world).
    const may = (id: string) => id !== u.athleteId && (young.has(u.athleteId) ? leaders.get(id) === 'staff' : leaders.has(id));
    out.push({ u, staff: false, ids: (leadersOf.get(u.groupId ?? '') ?? []).filter(may) });
  }
  return out;
}

/**
 * The cron tick's step, in the evening (REMINDER_EVENING): who hears about the questions that have waited the staff-set
 * hours (readReminderHours, default 12): the trainee's own coaches first, a day later the leader of their pack (whoHears),
 * and nobody else. One push a person an evening however many questions, and each question once.
 * Names and a count, never the text.
 */
export async function runAskCoachLeaderReminders(
  db: SupabaseClient,
  now: Date,
  ledger: Ledger,
): Promise<number> {
  const { hour } = israelNow(now);
  if (hour < REMINDER_EVENING[0] || hour >= REMINDER_EVENING[1]) return 0;
  if (!(await unhandledEnabled(db))) return 0;
  const [{ rows, closedUnread }, { hours, unread }] = await Promise.all([loadUnhandled(db, { nowMs: now.getTime() }), readReminderHours(db)]);
  // Not known what was closed: nobody is reminded of a closed question. The next tick of the evening asks again.
  // The hours not read, the same: the default may be earlier than what the staff set.
  if (closedUnread || unread) return 0;

  type Item = { u: UnhandledRow; staff: boolean; coverTo?: string | null };
  const byPerson = new Map<string, Item[]>();
  const day = israelToday(now);
  let hears: Hears[];
  try { hears = await whoHears(db, rows, hours, day); } catch (err) {
    console.error('[ask-coach-unhandled] who hears was not read, nobody is reminded this time:', errorCode(err));
    return 0;
  }
  for (const { u, staff, ids, covers } of hears) for (const id of ids) byPerson.set(id, [...(byPerson.get(id) ?? []), { u, staff, coverTo: covers?.get(id) }]);
  // One read for all of them, not one each every five minutes (Sentry WEB-6).
  const fired = await firedTags(db, [...byPerson].flatMap(([id, list]) => [eveningTag(id, day), ...list.map(({ u }) => reminderTag(id, u))]));
  let sent = 0;
  for (const [id, list] of byPerson) {
    const evening = eveningTag(id, day);
    const waiting = list.filter(({ u }) => !fired.has(reminderTag(id, u)));
    if (fired.has(evening) || !waiting.length || (await ledger.already(evening)) !== false) continue;
    // Asked again one by one before a push: the batched read answers "none fired" when it fails.
    const fresh: Item[] = [];
    for (const i of waiting) if ((await ledger.already(reminderTag(id, i.u))) === false) fresh.push(i);
    if (!fresh.length) continue;
    // Saved before the push: a tick that stops halfway must not remind twice. A question that was not saved waits.
    if (!(await ledger.claimFired(evening))) continue;
    const told: Item[] = [];
    for (const i of fresh) if (await ledger.claimFired(reminderTag(id, i.u))) told.push(i);
    // Nothing to say: the evening is given back, or it would stop the next run of it.
    if (!told.length) { await ledger.releaseFired(evening); continue; }
    // The names of whom they only cover are gone from the inbox with the cover, so those are a row of their own.
    const byCover = (i: Item) => typeof i.coverTo === 'string';
    const parts = [told.filter((i) => !byCover(i)), told.filter(byCover)].filter((part) => part.length);
    let reached = false;
    for (const part of parts) {
      const tags = part.map((i) => reminderTag(id, i.u));
      const staff = part.some((i) => i.staff);
      const coverTo = part.flatMap((i) => i.coverTo ?? []).sort().pop();
      const only = part.length === 1 ? part[0].u : null;
      const p = { names: part.map(({ u }) => u.name), hours: part[0].u.waitingHours };
      try {
        const res = await notifyAthlete({
          athleteId: id,
          kind: ASK_COACH_UNHANDLED_KIND,
          actorAthleteId: null,
          ...(coverTo ? { coverTo } : {}),
          copy: (locale) => (staff ? askCoachUnhandledStaffCopy(locale, p) : askCoachUnhandledLeaderCopy(locale, p)),
          url: staff
            ? academyThreadUrl({ recipientIsStaff: true, traineeId: only?.athleteId ?? null })
            : teammateHref(only?.athleteId) ?? '/dashboard', // who asked; never the thread
          tag: coverTo && parts.length > 1 ? 'ask-coach-unhandled-cover' : 'ask-coach-unhandled',
          category: staff ? 'management' : 'coach',
        });
        // No phone took it and no inbox row was saved: nobody was told. Not known whether a phone has it = told.
        if (res.lost && res.delivered === 0 && !res.unsure) throw new Error('neither the push nor the inbox row went');
        reached = true;
      } catch (err) {
        // notifyAthlete throws only before the push, and what was lost reached nobody: the next run may.
        console.error('[ask-coach-unhandled] reminder failed:', errorCode(err));
        for (const t of tags) await ledger.releaseFired(t);
        continue;
      }
      for (const t of tags) await ledger.markFired(t, 1); // finished, or the tick would report them as cut
    }
    if (reached) { sent += 1; await ledger.markFired(evening, 1); } else await ledger.releaseFired(evening);
  }
  return sent;
}
