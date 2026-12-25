import { planDayKey } from '@/lib/plans/workout-parsing';
import type { DispatchRosterEntry } from './week-status';

/**
 * Which days of a trainee's own week never left, for GET /api/academy/dispatch. One delivery row used to
 * count as "sent": a send that broke in the middle, or a club workout, hid the days of the week that have none.
 *
 * Only days are compared. Of two workouts on one day, one that is missing is not seen here.
 */
export interface UnsentDays {
  /** Today or later, a send would write a workout, and nothing was recorded for it. null = could not be decided. */
  unsentDays: string[] | null;
  /**
   * Passed, with no record. The day may have been added after it passed (a week is edited in place, and its row
   * does not say when), so it is not called unsent. It is not "all sent" either.
   */
  uncheckedDays: string[];
}

/** Both are absent from a server that does not compare the days. */
export type RosterWithUnsent = DispatchRosterEntry & Partial<UnsentDays>;

export function unsentDays(input: {
  weekStart: string;
  /** The workouts of the own week that a send writes (`hasSteps`). */
  sendable: ReadonlyArray<{ dayOfWeek?: unknown }>;
  /** Days with a delivery that is not of the club's plan, whatever its status: a failed one has its own row on the screen. */
  recorded: ReadonlySet<string>;
  /** Days written for this trainee by hand, a race for one. The send leaves them alone. */
  held: ReadonlySet<string>;
  /** Israel's day on which the week was saved. null = not known. */
  savedOn: string | null;
  today: string;
}): UnsentDays {
  const days = input.sendable.map((w) => w.dayOfWeek);
  if (!days.every((d): d is number => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6)) {
    return { unsentDays: null, uncheckedDays: [] };
  }
  const open = [...new Set(days.map((d) => planDayKey(input.weekStart, d)))].sort()
    .filter((day) => !input.recorded.has(day) && !input.held.has(day));
  return {
    unsentDays: open.filter((day) => day >= input.today),
    // A day that had passed before the week was saved was never going to be sent.
    uncheckedDays: open.filter((day) => day < input.today && !(input.savedOn && day < input.savedOn)),
  };
}
