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
import { firedTags } from '@/lib/cron/tick-batch';
import type { TickLedger } from '@/lib/cron/tick-ledger';
import { askCoachUnhandledLeaderCopy, askCoachUnhandledStaffCopy } from '@/lib/notifications/copy';
import { israelNow, israelToday } from '@/lib/utils';
import { academyThreadUrl } from './deep-links';
import { coachIdsForWrite } from './trainee-coaches';
import { academyManagerAthleteIds } from './thread-server';
import { teammateHref } from '@/lib/athletes/profile-link';
import { academyChannelId, snapshotFromMessages, type ThreadSnapshot } from './thread';
import {
  ASK_COACH_LEADER_REMINDER_HOURS, ASK_COACH_REMINDER_HOURS_KEY, ASK_COACH_UNHANDLED_KIND,
  closedKey, dueForEveningReminder, eveningTag, isClosed, parseReminderHours, REMINDER_EVENING, reminderTag, unhandledList,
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
    if (error) { console.error('[ask-coach-unhandled] closed questions not read:', error); return null; }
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
 * a bad value or a failed read → the default 12, with `isDefault: true`. Never throws.
 */
export async function readReminderHours(db: SupabaseClient): Promise<{ hours: number; isDefault: boolean }> {
  try {
    const { data, error } = await db.from('app_settings').select('value').eq('key', ASK_COACH_REMINDER_HOURS_KEY).maybeSingle();
    if (error) throw error;
    const hours = parseReminderHours((data as { value: string | null } | null)?.value ?? null);
    return hours == null ? { hours: ASK_COACH_LEADER_REMINDER_HOURS, isDefault: true } : { hours, isDefault: false };
  } catch (err) {
    console.error('[ask-coach-unhandled] reminder hours unreadable, using the default:', err);
    return { hours: ASK_COACH_LEADER_REMINDER_HOURS, isDefault: true };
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
  if (error) { console.error('[ask-coach-unhandled] trainees not read:', error); return { rows: [], degraded: true }; }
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
    console.error('[ask-coach-unhandled] Stream unavailable:', err);
    return { rows: [], degraded: true };
  }

  const groupOf = new Map(roster.map((a) => [a.id, a.group_id]));
  const rows = unhandledList(snapshots, opts.nowMs ?? Date.now())
    .map((u) => ({ ...u, groupId: groupOf.get(u.athleteId) ?? null }));
  return { rows, degraded: false };
}

/** `claimFired` saves the row and says whether it was saved: a push goes out only after a yes, or every tick would send it again. */
type Ledger = Pick<TickLedger, 'already' | 'claimFired' | 'releaseFired' | 'markFired'>;

/** Who hears about one question: `staff` can open the thread, a pack leader only the trainee's profile. */
async function peopleFor(db: SupabaseClient, u: UnhandledRow): Promise<Map<string, { staff: boolean }>> {
  const out = new Map<string, { staff: boolean }>();
  // Each list on its own: one that was not read is nobody yet, nothing is saved for it, and the next tick asks again.
  try {
    if (u.groupId) for (const id of await packLeaderIds(db, u.groupId, { strict: true })) out.set(id, { staff: false });
  } catch (err) {
    console.error('[ask-coach-unhandled] pack leaders not read:', err);
  }
  try {
    const coaches = await coachIdsForWrite(db, u.athleteId); // null = not read, which is not "no coach"
    const staff = coaches?.length === 0 ? await academyManagerAthleteIds(db, { strict: true }) : coaches ?? [];
    for (const id of staff) out.set(id, { staff: true });
  } catch (err) {
    console.error('[ask-coach-unhandled] coaches not read:', err);
  }
  out.delete(u.athleteId);
  return out;
}

/**
 * The cron tick's step, in the evening (REMINDER_EVENING): who hears about the questions that have waited the staff-set
 * hours (readReminderHours, default 12). The trainee's own coaches, or the academy managers when they have none (E-02),
 * and the leader of their pack. One push a person an evening however many questions, and each question once.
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
  const [{ rows, closedUnread }, { hours }] = await Promise.all([loadUnhandled(db, { nowMs: now.getTime() }), readReminderHours(db)]);
  // Not known what was closed: nobody is reminded of a closed question. The next tick of the evening asks again.
  if (closedUnread) return 0;

  type Item = { u: UnhandledRow; staff: boolean };
  const byPerson = new Map<string, Item[]>();
  for (const u of rows.filter((r) => dueForEveningReminder(r, hours))) {
    for (const [id, { staff }] of await peopleFor(db, u)) byPerson.set(id, [...(byPerson.get(id) ?? []), { u, staff }]);
  }
  const day = israelToday(now);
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
    const tags = [evening, ...told.map((i) => reminderTag(id, i.u))];
    const staff = told.some((i) => i.staff);
    const only = told.length === 1 ? told[0].u : null;
    const p = { names: told.map(({ u }) => u.name), hours: told[0].u.waitingHours };
    try {
      await notifyAthlete({
        athleteId: id,
        kind: ASK_COACH_UNHANDLED_KIND,
        actorAthleteId: null,
        copy: (locale) => (staff ? askCoachUnhandledStaffCopy(locale, p) : askCoachUnhandledLeaderCopy(locale, p)),
        url: staff
          ? academyThreadUrl({ recipientIsStaff: true, traineeId: only?.athleteId ?? null })
          : teammateHref(only?.athleteId) ?? '/dashboard', // who asked; never the thread
        tag: 'ask-coach-unhandled',
        category: staff ? 'management' : 'coach',
      });
      sent += 1;
    } catch (err) {
      // notifyAthlete throws only before the push: nobody was told, so the next run may.
      console.error('[ask-coach-unhandled] reminder failed:', err);
      for (const t of tags) await ledger.releaseFired(t);
      continue;
    }
    for (const t of tags) await ledger.markFired(t, 1); // finished, or the tick would report them as cut
  }
  return sent;
}
