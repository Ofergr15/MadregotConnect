import type { createServerClient } from '@/lib/supabase/server';
import { readClubEnablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { msg } from '@/lib/notifications/catalog';
import { pushDecision, sendNotification } from '@/lib/notifications/send';
import { subscriptionsForAthletes } from '@/lib/push';
import { membersWithoutSource, type NoSourceRow } from './no-source';

/**
 * The one reminder a member without a data source gets (item 99b): from 24 hours after they were approved, once ever.
 *
 * Behind `no_source_nudge`, OFF by default, because it sends. The words name no provider and
 * promise nothing: Garmin is refusing new connections from us, and Strava's terms on who may see a member's runs are
 * waiting for the owner's decision. They only say runs are not arriving yet and open the connections screen.
 *
 * "Once" is a row per member in `app_settings` (`key` is the primary key), INSERTED before the push: a second tick, or
 * a second instance, loses the insert and sends nothing. A push that then fails is not tried again.
 * Nobody spends their one reminder on a push that would not arrive: muted, in quiet hours, or no device = left for a
 * later day, until 14 days after approval.
 */
type Db = ReturnType<typeof createServerClient>;

export const NO_SOURCE_NUDGE_FEATURE = 'no_source_nudge' as const;
export const NO_SOURCE_NUDGE_KIND = 'connect_source';
/** Israel hour the tick calls this at. */
export const NO_SOURCE_NUDGE_HOUR = 11;
export const NUDGE_AFTER_MS = 24 * 3_600_000;
/** Older members are not chased when the switch is turned on. */
export const NUDGE_UNTIL_MS = 14 * 24 * 3_600_000;
export const nudgeKey = (athleteId: string) => `connectnudge:${athleteId}`;

export async function noSourceNudgeOn(db: Db): Promise<boolean> {
  const { rows, failed } = await readClubEnablementRows([NO_SOURCE_NUDGE_FEATURE], db as never);
  return !failed && resolveClubScope(NO_SOURCE_NUDGE_FEATURE, rows ?? []);
}

/** Who is due, before asking what they already got. Youth are out: their app is their coach's and parents' business. */
export function nudgeDue(m: NoSourceRow, nowMs: number): boolean {
  if (m.youth) return false;
  // Paused or injured: no runs to expect. Only an empty value reads as active.
  if (m.availability && m.availability !== 'active') return false;
  // Never in the app: the join reminders speak to them (lib/onboarding/join-reminder.ts).
  if (!m.last_seen_at || !m.approved_at) return false;
  const age = nowMs - Date.parse(m.approved_at);
  if (!(age >= NUDGE_AFTER_MS && age <= NUDGE_UNTIL_MS)) return false;
  return pushDecision(NO_SOURCE_NUDGE_KIND, m, nowMs) === 'send';
}

/** Returns how many were sent. Throws when a read fails: then nobody is sent anything. */
export async function runNoSourceNudge(db: Db, now: Date): Promise<number> {
  if (!(await noSourceNudgeOn(db))) return 0;
  const due = (await membersWithoutSource(db)).filter((m) => nudgeDue(m, now.getTime()));
  if (!due.length) return 0;

  const { data, error } = await db.from('app_settings').select('key').in('key', due.map((m) => nudgeKey(m.id)));
  if (error) throw error;
  const had = new Set(((data || []) as Array<{ key: string }>).map((r) => r.key));
  const left = due.filter((m) => !had.has(nudgeKey(m.id)));
  if (!left.length) return 0;
  const reachable = new Set((await subscriptionsForAthletes(left.map((m) => m.id))).map((s) => s.athlete_id));

  let sent = 0;
  for (const m of left) {
    if (!reachable.has(m.id)) continue;
    const at = now.toISOString();
    const claim = await db.from('app_settings').insert({ key: nudgeKey(m.id), value: at, updated_at: at });
    if (claim.error) continue;   // someone else sent it, or we cannot remember that we did
    await sendNotification(NO_SOURCE_NUDGE_KIND, [m.id], {
      copy: (locale) => ({ title: msg(locale, 'connectSource.title'), body: msg(locale, 'connectSource.body') }),
      url: '/dashboard/profile?tab=datasource',
      tag: NO_SOURCE_NUDGE_KIND,
    });
    sent++;
  }
  return sent;
}
