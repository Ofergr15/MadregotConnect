import { isIanaZone } from '@/lib/events/schedule';
import { israelToday } from '@/lib/utils';

// WHICH DAY IT IS FOR THE RUNNER, for a send to a watch: a day that has passed is not sent again.
// The phone may say its own zone (`timeZone` in the body). A coach's send, the clock and an older app
// don't, and then nobody knows where the runner is.

const dayIn = (timeZone: string, now: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

/** The runner's own date by the phone's zone. Undefined = not known: no zone, or not one. */
export function runnerDay(timeZone: unknown, now: Date = new Date()): string | undefined {
  return isIanaZone(timeZone) ? dayIn(timeZone, now) : undefined;
}

/**
 * The first day that may still be sent. `today` (runnerDay) when it is known. Not known: the earlier of
 * Israel's day and the day at the western end of the map, so a day has passed only when it passed
 * everywhere. That is Israel's yesterday until 14:00 (15:00 in summer), and Israel's today after it.
 */
export function firstOpenDay(today?: string, now: Date = new Date()): string {
  if (today) return today;
  const [home, west] = [israelToday(now), dayIn('Etc/GMT+12', now)];
  return west < home ? west : home;
}

/** The last day a runner may already be in: up to it, a workout that was run is looked for before a send. */
export function lastStartedDay(today?: string, now: Date = new Date()): string {
  const [home, there] = [israelToday(now), today ?? dayIn('Pacific/Kiritimati', now)];
  return there > home ? there : home;
}

/** Only the `timeZone` of a request's body, and nothing else of it. No body, or not JSON: none. */
export async function phoneZoneOf(request: Request): Promise<unknown> {
  const body = await request.json().catch(() => null) as { timeZone?: unknown } | null;
  return body?.timeZone;
}
