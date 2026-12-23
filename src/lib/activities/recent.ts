import { israelToday } from '@/lib/utils';

/** A run or a record this many days old, or newer, is news. Older is the record catching up. */
export const NEWS_DAYS = 3;

/** The first Israel date (YYYY-MM-DD) that still counts as recent. */
export function recentSince(now: Date = new Date()): string {
  const d = new Date(`${israelToday(now)}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - NEWS_DAYS);
  return d.toISOString().slice(0, 10);
}

/**
 * Whether a stored start_time (or a plain date) is recent. start_time holds the runner's local
 * time, so its first ten characters are the day of the run. No date, or a broken one: not recent.
 */
export function isRecentDate(date: string | null | undefined, now: Date = new Date()): boolean {
  const day = /^\d{4}-\d{2}-\d{2}/.exec((date ?? '').trim())?.[0];
  return !!day && day >= recentSince(now);
}
