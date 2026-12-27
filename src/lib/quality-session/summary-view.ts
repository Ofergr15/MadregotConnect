import type { DaySummary } from './team-summary';
import { addDaysToDateStr, planWeekStartOf } from '@/lib/utils';

/** What the "סיכום יומי" page reads from GET /api/quality-summary (its header has the shape), and the page's own small rules. */
/** One member per state: TypeScript only rules a member out when its state is a single word. */
export type DayAnswer = DaySummary | { date: string; state: 'upcoming' } | { date: string; state: 'not_marked' };
export interface SummaryAnswer { updatedAt: string; minPeople: number; date: string; weekMarked: string[]; day: DayAnswer }
export type HistoryDay = Pick<DaySummary, 'date' | 'state' | 'workouts' | 'total'>;
export interface HistoryAnswer { days: HistoryDay[]; next: string | null }

/** The route's own limits: the last 182 days, and a week ahead. */
const BACK = 182, AHEAD = 7;
export const mayOpen = (date: string, today: string) => date >= addDaysToDateStr(today, -BACK) && date <= addDaysToDateStr(today, AHEAD);

/** The day the address asks for, when it is a real one inside the limits; else today. */
export function dayFrom(raw: string | null, today: string): string {
  const real = !!raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) && new Date(`${raw}T12:00:00Z`).toISOString().slice(0, 10) === raw;
  return real && mayOpen(raw, today) ? raw : today;
}

export const weekDays = (date: string) => Array.from({ length: 7 }, (_, i) => addDaysToDateStr(planWeekStartOf(date), i));

/** The same weekday of the week before or after, or the nearest day of it that may be opened; null = none of it may. */
export function weekStep(date: string, by: -1 | 1, today: string): string | null {
  const to = addDaysToDateStr(date, by * 7);
  if (mayOpen(to, today)) return to;
  const open = weekDays(to).filter((d) => mayOpen(d, today));
  return (by < 0 ? open[0] : open.at(-1)) ?? null;
}

/** "22.12" */
export const shortDate = (date: string) => `${Number(date.slice(8, 10))}.${Number(date.slice(5, 7))}`;
export const dowOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();

/**
 * One more page of marked days. The route may answer an empty page with `next` set (nothing marked in that stretch): then
 * the next stretch is asked for, a bounded number of times.
 */
export async function readHistory(read: (path: string) => Promise<HistoryAnswer>, before: string, limit: number): Promise<HistoryAnswer> {
  let from = before;
  for (let i = 0; i < 8; i += 1) {
    const page = await read(`/api/quality-summary?before=${from}&limit=${limit}`);
    if (page.days.length || !page.next) return page;
    from = page.next;
  }
  return { days: [], next: null };
}
