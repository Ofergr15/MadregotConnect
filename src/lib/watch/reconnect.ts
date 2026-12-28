import { errorCode } from '@/lib/errors/swallowed';
import { createServerClient } from '@/lib/supabase/server';
import { getDisplayWeekStart } from '@/lib/plans/workout-parsing';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { readDaySession } from '@/lib/day-session/server';
import { easyWeekConnected } from '@/lib/plans/easy-week-end';
import { startDaySessionSend } from '@/lib/day-session/watch';
import { firstOpenDay } from './local-day';
import { missingForAthletes } from './missing';
import { pushOwnWeek } from './own-week';
import { SEND_RUNNING } from './send-words';
import { approvedForWatch } from './approved';

// A runner reconnects Garmin → what was waiting for them goes to the watch by itself
// (mockup watch-send-next, A3): the one-day sessions they were sent, and their week (their own,
// or the club's once the coach sent it), from today on. Answers how many days went, for the "האימונים שחיכו נשלחו לשעון
// שלך" line on the screen that just connected them.

/**
 * `today`: the runner's own date when their phone said its zone (./local-day). null = the runner, their approval or their
 * one-day sessions could not be read, so nothing was sent: not the same as 0, "nothing was waiting".
 */
export async function sendWaitingAfterReconnect(athleteId: string, today?: string): Promise<number | null> {
  const done = await easyWeekConnected(createServerClient(), athleteId);
  return sendWaitingOfWeek(athleteId, getDisplayWeekStart(new Date()), today, done);
}

/**
 * The week after this one, by the very same rules: a week that was given to them (or the club's, once it went to the
 * watches). It was published while their watch was off, and no later run sends it by itself. From Saturday evening the
 * week above is that one already. `now`: when they connected, which decided what "this week" was; the send comes later.
 */
export async function sendNextWeekAfterReconnect(athleteId: string, today?: string, now: Date = new Date()): Promise<number | null> {
  const next = addDaysToDateStr(planWeekStartOf(israelToday(now)), 7);
  return next === getDisplayWeekStart(now) ? 0 : sendWaitingOfWeek(athleteId, next, today);
}

async function sendWaitingOfWeek(athleteId: string, weekStart: string, today?: string, done: ReadonlySet<string> = new Set()): Promise<number | null> {
  const db = createServerClient();
  const { data: athlete, error: athleteError } = await db.from('athletes').select('id, garmin_auth, is_academy, group_id').eq('id', athleteId).maybeSingle();
  if (athleteError) return notRead(athleteError);
  if (!athlete?.garmin_auth) return 0;
  // A pending runner may connect their watch; the club's workouts wait for the approval.
  const approved = await approvedForWatch(db, [athleteId], { orThrow: true }).catch(notRead);
  if (!approved) return null;
  if (!approved.has(athleteId)) return 0;
  // It throws when whose pack this is could not be read.
  const all = await missingForAthletes([athlete], weekStart, firstOpenDay(today), db, { reconnected: true }).catch(notRead);
  if (!all) return null;
  const found = all.get(athleteId);
  // `done`: their easy run of that day was run (lib/plans/easy-week-end.ts), and nothing more goes for it.
  const m = found && { ...found, missing: found.missing.filter((d) => !done.has(d)) };
  if (!m?.missing.length) return 0;

  const { data: dayRows, error: dayError } = await db.from('workout_deliveries').select('workout_date')
    .eq('athlete_id', athleteId).is('plan_id', null).like('workout_key', 'day:%').in('workout_date', m.missing);
  // Which dates are a one-day session's is not known: the club's week could take their place.
  if (dayError) return notRead(dayError);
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
      const send = await startDaySessionSend(session, [athleteId], null, today);
      await send.work;
      if (!send.queued || send.failed?.length) failed.add(date);
      else sent += send.queued;
    } catch (err) {
      failed.add(date);
      console.error('[watch/reconnect] a one-day session did not go:', errorCode(err));
    }
  }
  if (m.missing.some((d) => !dayDates.has(d))) {
    const r = await pushOwnWeek(athleteId, weekStart, { without: new Set([...failed, ...done]), today });
    // The kind of it only: what Garmin wrote may name somebody.
    if (r.status === SEND_RUNNING || r.status === 'failed') console.error('[watch/reconnect] the week did not go:', r.status === 'failed' ? 'refused or not read' : 'another send is running');
    if (r.status === 'ok') sent += m.missing.filter((d) => !dayDates.has(d) && !r.moved?.includes(d)).length;
  }
  return sent;
}

function notRead(err: unknown): null {
  console.error('[watch/reconnect] not read, nothing sent:', errorCode(err));
  return null;
}

/** At most `ms`: a reconnect screen must never hang on Garmin. */
export async function withinMs<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p.catch(() => fallback), new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);
}
