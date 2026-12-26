import { formatActivityDateWith } from '@/lib/utils';

/**
 * The one date shape on the coach's workout-feedback page: "5 בדצמ׳".
 *
 * The page used to print three: `19.12` on the lines and the waiting labels,
 * `5 בדצמ׳` on the missing card, and the feedback card's own
 * `new Date(startTime).toLocaleDateString(...)`. That last one read the run's
 * start_time in the viewer's timezone, but start_time is the athlete's wall clock
 * stored as UTC parts (CLAUDE.md, "Activity timestamps are UTC-shaped, not UTC"),
 * so in an Israel browser a 22:30 run showed up on the NEXT day, and Garmin's raw
 * "2026-12-05 22:30:00" form (no offset) was read as local time on top of that.
 *
 * The page is Hebrew-only (every string on it is), so the locale stays he-IL.
 */
const LOCALE = 'he-IL';
const DAY_MONTH: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' };

/** A run's date, from `athlete_activities.start_time` (UTC-shaped wall clock). */
export function runDate(startTime: string): string {
  return formatActivityDateWith(startTime, LOCALE, DAY_MONTH);
}

/**
 * When something was written (`created_at`, a reply's time): a real instant,
 * so it is read on Israel's clock, in the same shape as a run's date.
 */
export function sentDate(iso: string): string {
  return new Date(iso).toLocaleDateString(LOCALE, { ...DAY_MONTH, timeZone: 'Asia/Jerusalem' });
}

/** The feedback card's date: the run's day if there is a run, else when it was sent. */
export function feedbackCardDate(it: { startTime: string | null; createdAt: string | null }): string {
  if (it.startTime) return runDate(it.startTime);
  return it.createdAt ? sentDate(it.createdAt) : '';
}
