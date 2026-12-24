import { createServerClient } from '@/lib/supabase/server';
import { getDisplayWeekStart } from '@/lib/plans/workout-parsing';
import { israelToday } from '@/lib/utils';
import { readDaySession } from '@/lib/day-session/server';
import { startDaySessionSend } from '@/lib/day-session/watch';
import { missingForAthletes } from './missing';
import { pushOwnWeek } from './own-week';
import { mayReceiveWorkouts } from './approved';

// A runner reconnects Garmin → what was waiting for them goes to the watch by itself
// (mockup watch-send-next, A3): the one-day sessions they were sent, and their week (their own,
// or the club's once the coach sent it), from today on. Answers how many days went, for the "האימונים שחיכו נשלחו לשעון
// שלך" line on the screen that just connected them.

export async function sendWaitingAfterReconnect(athleteId: string): Promise<number> {
  const db = createServerClient();
  const { data: athlete } = await db.from('athletes').select('id, garmin_auth, is_academy, group_id').eq('id', athleteId).maybeSingle();
  if (!athlete?.garmin_auth) return 0;
  // A pending runner may connect their watch; the club's workouts wait for the approval.
  if (!(await mayReceiveWorkouts(db, athleteId))) return 0;
  const weekStart = getDisplayWeekStart(new Date());
  const m = (await missingForAthletes([athlete], weekStart, israelToday(), db, { reconnected: true })).get(athleteId);
  if (!m?.missing.length) return 0;

  const { data: dayRows, error: dayError } = await db.from('workout_deliveries').select('workout_date')
    .eq('athlete_id', athleteId).is('plan_id', null).like('workout_key', 'day:%').in('workout_date', m.missing);
  // Which dates are a one-day session's is not known: the club's week could take their place.
  if (dayError) return 0;
  // A day of a week written for them is that week's workout, never the club's session of the date.
  const own = new Set(m.ownDates);
  const dayDates = new Set(((dayRows || []) as Array<{ workout_date: string }>).map((r) => r.workout_date).filter((d) => !own.has(d)));

  let sent = 0;
  // The one-day sessions that did not go. The club's workout of such a date is not sent in their place.
  const failed = new Set<string>();
  for (const date of dayDates) {
    // One day that could not go stays missing; the other days, and what already went, are still counted.
    try {
      const { session } = await readDaySession(date);
      // No session to send any more: the date is the week's, and goes with it below.
      if (!session?.publishedAt || !session.steps.length) { dayDates.delete(date); continue; }
      const send = await startDaySessionSend(session, [athleteId], null);
      await send.work;
      if (!send.queued || send.failed?.length) failed.add(date);
      else sent += send.queued;
    } catch (err) {
      failed.add(date);
      console.error('[watch/reconnect] a one-day session did not go:', err);
    }
  }
  if (m.missing.some((d) => !dayDates.has(d))) {
    const r = await pushOwnWeek(athleteId, weekStart, { without: failed });
    if (r.status === 'ok') sent += m.missing.filter((d) => !dayDates.has(d)).length;
  }
  return sent;
}

/** At most `ms`: a reconnect screen must never hang on Garmin. */
export async function withinMs<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p.catch(() => fallback), new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);
}
