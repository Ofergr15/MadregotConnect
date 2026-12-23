import { israelToday } from '@/lib/utils';

/** A run or a record this many days old, or newer, is news. Older is the record catching up. */
export const NEWS_DAYS = 3;

/**
 * A race becomes a race only when somebody opens the race history or tags it, often days after
 * it was run, so it stays news for longer.
 */
export const RACE_NEWS_DAYS = 14;

/** The first Israel date (YYYY-MM-DD) that still counts as recent. */
export function recentSince(days: number = NEWS_DAYS, now: Date = new Date()): string {
  const d = new Date(`${israelToday(now)}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

/**
 * Whether a stored start_time (or a plain date) is recent. start_time holds the runner's local
 * time, so its first ten characters are the day of the run. No date, or a broken one: not recent.
 */
export function isRecentDate(date: string | null | undefined, since: string = recentSince()): boolean {
  const day = /^\d{4}-\d{2}-\d{2}/.exec((date ?? '').trim())?.[0];
  return !!day && day >= since;
}

/**
 * Whether a sync is a routine one, so that a run it stores is new even if it was run more than
 * NEWS_DAYS ago (a watch that reached the phone a week late). A first sync, its retry after a
 * failure, or a reconnect after a long gap brings the past in, and that is not news. Both signs
 * are needed: the provider answered in the last days, and most of its list was already stored
 * (a first sync that failed half way is stamped too, but has stored next to nothing).
 */
export function isRoutineSync(
  sync: { lastSyncAt: string | null | undefined; stored: number; added: number },
  now: Date = new Date(),
): boolean {
  const last = sync.lastSyncAt ? Date.parse(sync.lastSyncAt) : NaN;
  return now.getTime() - last <= NEWS_DAYS * 86_400_000 && sync.stored > sync.added;
}

/** Runs a routine sync just stored (athlete_activities ids): news whatever their date. */
export interface NewsOptions { newRunIds?: ReadonlySet<string> }

/**
 * The test for a stored run of the past: older than `days`, and not one of `newRunIds`. Built
 * once per pass, because the cutoff costs a date formatter and a pass can read 3,000 runs.
 */
export function oldRunTest(opts: NewsOptions = {}, days: number = NEWS_DAYS): (run: { id?: string | null; start_time: string }) => boolean {
  const since = recentSince(days);
  return (run) => !isRecentDate(run.start_time, since) && !(run.id && opts.newRunIds?.has(run.id));
}
