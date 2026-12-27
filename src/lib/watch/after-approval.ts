import { after } from 'next/server';
import { settled } from '@/lib/athletes/away';
import { readAway } from '@/lib/athletes/away-server';
import { isFeatureEnabled } from '@/lib/features/server';
import { createServerClient } from '@/lib/supabase/server';
import { getDisplayWeekStart } from '@/lib/plans/workout-parsing';
import { ageOn } from '@/lib/u21/intake';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { isYouthNow } from '@/lib/youth/world';
import { sendNextWeekAfterReconnect, sendWaitingAfterReconnect } from './reconnect';

// A runner may connect their watch while they wait for the approval, and the club's workouts wait with them
// (./approved.ts). Nothing sent them once the approval came: the week had gone out already, and no later run goes back.
// Behind `watch_send_after_approval`, asked for that runner: off, or not read = nothing is sent.

/** Out of the club, or their access was taken away: an approval of an old request does not put workouts on their watch. */
const OUT = ['removed', 'disconnected', 'inactive', 'paused'];
const ADULT = 21;

/**
 * For the request that turned the approval on, and only for it: what waits goes to the watch once the answer is out.
 * Never throws, and never holds or fails the approval.
 */
export function sendWaitingAfterApproval(athleteId: string): void {
  const approvedAt = new Date();
  const send = () => sendBothWeeks(athleteId, approvedAt).catch(notSent);
  try { after(send); } catch { void send(); } // outside a request there is no "after the response"
}

const notSent = (e: unknown) => console.error('[watch/after-approval] not sent:', (e as { code?: string })?.code ?? (e as Error)?.name);

/**
 * The rules of a reconnect (./reconnect.ts: approved, a week that was given and sent, never twice at once): this week, then the
 * next one when it went out already. And rules that are only for here, where nobody is holding the phone (a read that fails = nothing):
 *  - only somebody in a pack, who is not under 21, not injured and not on a break; a break that begins in a week holds that week;
 *  - from Israel's today on. A reconnect whose phone did not say its zone also sends Israel's yesterday until the afternoon;
 *  - only a week of which no workout was ever put on their watch, or is on its way there. A send replaces what it finds on its days, and
 *    somebody who was in the club before may still have some. They have "send to watch" in the app.
 */
async function sendBothWeeks(athleteId: string, approvedAt: Date): Promise<void> {
  const db = createServerClient();
  if (!(await isFeatureEnabled('watch_send_after_approval', athleteId, db))) return;
  const { data, error } = await db.from('athletes').select('status, approved, group_id, birth_date, garmin_auth:has_garmin').eq('id', athleteId).maybeSingle();
  if (error) throw error;
  const who = data as { status?: string | null; approved?: boolean | null; group_id?: string | null; birth_date?: string | null; garmin_auth?: unknown } | null;
  if (!who?.garmin_auth || who.approved !== true || !who.group_id || OUT.includes(who.status ?? '')) return;
  // No birth date, or one that says nothing, is not an adult's. They have "send to watch" in the app.
  if (!who.birth_date || (ageOn(who.birth_date, approvedAt) ?? 0) < ADULT) return;
  if (await isYouthNow(db, athleteId)) return;
  const today = israelToday(approvedAt);
  const away = (await readAway(db, [athleteId]))?.[0];
  const now = away && settled(away, today);
  if (now?.availability !== 'active') return;

  const free = async (week: string) => {
    if (now.break && now.break.from <= addDaysToDateStr(week, 6)) return false;
    const { data: rows, error: rowsError } = await db.from('workout_deliveries').select('garmin_workout_id, status').eq('athlete_id', athleteId)
      .gte('workout_date', week).lte('workout_date', addDaysToDateStr(week, 6));
    if (rowsError) throw rowsError;
    return !((rows || []) as Array<{ garmin_workout_id: string | null; status: string | null }>).some((r) => r.garmin_workout_id || r.status !== 'failed');
  };
  const week = getDisplayWeekStart(approvedAt);
  const next = addDaysToDateStr(planWeekStartOf(today), 7);
  // One after the other: both go to the same Garmin account. One that fails does not hold the other.
  try {
    // The send asks the clock which week it is: when that has just changed, the week checked here is not the one it would send.
    if (await free(week) && getDisplayWeekStart(new Date()) === week) await sendWaitingAfterReconnect(athleteId, today);
  } catch (e) { notSent(e); }
  // From Saturday evening the week above is that one already.
  if (next !== week && await free(next)) await sendNextWeekAfterReconnect(athleteId, today, approvedAt);
}
