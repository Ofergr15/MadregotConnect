/**
 * The week of a pack, of the club's runners, or of a coach's own trainees (R160): the month's summary (month-summary.ts) with other
 * days, so who is counted, who is hidden and who is named are the same rules, in the same code.
 *
 *  - The week is the plan's, Sunday to Saturday in Israel, up to today. While it is still going it is held against the
 *    week before only up to yesterday, on both sides: today is not over, and would be a drop every morning.
 *  - "No recorded run": none in the 7 days that end with the last day shown. For a week that is over, that is the week itself.
 *  - A rise in km: half as much again and 15 km more than the week before, which had 15 at least; said once the week is over.
 *  - "Came back": a run this week after 4 weeks with none, of somebody who recorded before them.
 *  - Who ran is there by name, in the order of the names, with km and runs unless those would give away a hidden pack or a few
 *    people who are not named. Nobody is put against the plan by name.
 */
import type { createServerClient } from '@/lib/supabase/server';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { buildMonthSummary, computeSummary, type MonthSummary, type MonthWindow, type SummaryAsk, type SummaryRules } from './month-summary';

/** Weeks looked back for a return. */
export const LOOKBACK_WEEKS = 4;
export const WEEK_RISE_KM = 15;

export type WeekSummary = Omit<MonthSummary, 'month' | 'previous'> & {
  /** Its Sunday. */
  week: string;
  previous: { week: string; through: string; runners: number; km: number; nowKm: number } | null;
};

export const isWeekStart = (day: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(`${day}T12:00:00Z`)) && addDaysToDateStr(day, 0) === day && planWeekStartOf(day) === day;

/** The days of a week up to today, and the days of the week before it is held against. The names are the month's: `month` is the week's Sunday. Pure. */
export function weekWindow(week: string, today: string): MonthWindow {
  const last = addDaysToDateStr(week, 6);
  const through = today < last ? today : last;
  const before = addDaysToDateStr(week, -7);
  const complete = today > last;
  const compareTo = complete ? last : addDaysToDateStr(today, -1);
  return { month: week, from: week, through, complete, compareTo, previous: { month: before, from: before, through: addDaysToDateStr(compareTo, -7) } };
}

export function weekRules(week: string): SummaryRules {
  return { quietDays: 7, riseKm: WEEK_RISE_KM, riseDays: 7, backRuns: 1, changeDays: 2, lookback: addDaysToDateStr(week, -7 * LOOKBACK_WEEKS), ran: true };
}

/** Pure. */
export function asWeek({ month, previous, ...rest }: MonthSummary): WeekSummary {
  if (!previous) return { week: month, ...rest, previous: null };
  const { month: before, ...numbers } = previous;
  return { week: month, ...rest, previous: { week: before, ...numbers } };
}

const span = (week: string, today: string) => {
  const window = weekWindow(week, today);
  return { window, today, rules: weekRules(week), parts: [{ from: window.from, to: window.through }] };
};

/** The group's week out of its runners' graded weeks, which cover the lookback too. Pure. */
export function buildWeekSummary(o: Omit<Parameters<typeof buildMonthSummary>[0], 'window' | 'rules' | 'parts'> & { week: string }): WeekSummary {
  const { week, ...rest } = o;
  return asWeek(buildMonthSummary({ ...rest, ...span(week, o.today) }));
}

/** Reads and builds. No `week` = this one. */
export async function computeWeekSummary(db: ReturnType<typeof createServerClient>, o: SummaryAsk & { week?: string | null }): Promise<WeekSummary> {
  const today = israelToday(o.now);
  const week = o.week || planWeekStartOf(today);
  const weeks = Array.from({ length: LOOKBACK_WEEKS + 1 }, (_, i) => addDaysToDateStr(week, 7 * (i - LOOKBACK_WEEKS)));
  return asWeek(await computeSummary(db, o, { ...span(week, today), weeks }));
}
