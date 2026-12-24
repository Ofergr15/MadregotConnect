// ── "לא טופל" — the reads and the leader reminder (T120) ────────────────────
// Pure rules in ./ask-coach-unhandled.ts. Everything here is best-effort: a Stream outage
// lists nothing and reminds nobody, it never throws into the cron tick.

import type { SupabaseClient } from '@supabase/supabase-js';
import { COACH_ID } from '@/lib/constants';
import { enablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { getStreamServerClient, CHANNEL_TYPE } from '@/lib/stream/server';
import { notifyAthlete } from '@/lib/push';
import { packLeaderIds } from '@/lib/packs/server';
import { firedTags } from '@/lib/cron/tick-batch';
import { askCoachUnhandledLeaderCopy } from '@/lib/notifications/copy';
import { teammateHref } from '@/lib/athletes/profile-link';
import { academyChannelId, snapshotFromMessages, type ThreadSnapshot } from './thread';
import {
  ASK_COACH_LEADER_REMINDER_HOURS, ASK_COACH_REMINDER_HOURS_KEY, ASK_COACH_UNHANDLED_KIND, dueForLeaderReminder,
  leaderReminderTag, parseReminderHours, unhandledList, type UnhandledAskCoach,
} from './ask-coach-unhandled';
import { isRosterTrainee } from './report';

export const UNHANDLED_FEATURE = 'ask_coach_unhandled' as const;

/** Only the newest message per side decides — same window as the inbox. */
const MESSAGE_WINDOW = 20;
/** Stream caps queryChannels at 30 per call. */
const CHANNEL_PAGE = 30;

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
 * `onlyIds` narrows to a coach's own trainees. `degraded` = Stream could not be read.
 */
export async function loadUnhandled(
  db: SupabaseClient,
  opts: { nowMs?: number; onlyIds?: string[] | null } = {},
): Promise<{ rows: UnhandledRow[]; degraded: boolean }> {
  const { data, error } = await db.from('athletes')
    .select('id, name, is_academy, approved, status, group_id')
    .eq('coach_id', COACH_ID);
  if (error) return { rows: [], degraded: false };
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

/**
 * The cron tick's step: remind the trainee's pack leader once per question that has
 * waited the staff-set hours (readReminderHours, default 12). The leader gets the name, never the text.
 */
export async function runAskCoachLeaderReminders(
  db: SupabaseClient,
  now: Date,
  ledger: { already: (tag: string) => Promise<boolean>; markFired: (tag: string, count: number) => Promise<void> },
): Promise<number> {
  if (!(await unhandledEnabled(db))) return 0;
  const [{ rows }, { hours }] = await Promise.all([loadUnhandled(db, { nowMs: now.getTime() }), readReminderHours(db)]);
  const due = rows.filter((u) => dueForLeaderReminder(u, hours) && u.groupId);
  // A question stays due until staff answer it, so most were reminded on an earlier tick: one
  // read for all of them, not one each every five minutes (Sentry WEB-6).
  const fired = await firedTags(db, due.map(leaderReminderTag));
  let sent = 0;
  for (const u of due) {
    if (!u.groupId) continue;
    const tag = leaderReminderTag(u);
    if (fired.has(tag) || await ledger.already(tag)) continue;
    const leaders = (await packLeaderIds(db, u.groupId)).filter((id) => id !== u.athleteId);
    let n = 0;
    for (const id of leaders) {
      try {
        await notifyAthlete({
          athleteId: id,
          kind: ASK_COACH_UNHANDLED_KIND,
          actorAthleteId: null,
          copy: (locale) => askCoachUnhandledLeaderCopy(locale, { name: u.name, hours: u.waitingHours }),
          url: teammateHref(u.athleteId) ?? '/dashboard', // who asked; never the thread
          tag: `ask-coach-unhandled-${u.athleteId}`,
          category: 'coach',
        });
        n += 1;
      } catch (err) {
        console.error('[ask-coach-unhandled] leader reminder failed:', err);
      }
    }
    // Marked even with no leader: the check ran for this question, and it is not re-asked.
    await ledger.markFired(tag, n);
    sent += n;
  }
  return sent;
}
