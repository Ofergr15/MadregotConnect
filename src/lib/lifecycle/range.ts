import { israelToday } from '@/lib/utils';
import { isIsoDate } from './reasons';

/** Both ends included, Israel dates. */
export interface DateRange { from: string; to: string }

const shiftDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * `?from=YYYY-MM-DD&to=YYYY-MM-DD`, shared by the leavers and the sources, so one range control drives both.
 * Default: the last 365 days, today included. Null = a bad date, from after to, or more than five years.
 */
export function parseRange(params: URLSearchParams, today: string = israelToday()): DateRange | null {
  const to = params.get('to') ?? today;
  if (!isIsoDate(to)) return null;
  const from = params.get('from') ?? shiftDays(to, -364);
  if (!isIsoDate(from) || from > to || from < shiftDays(to, -5 * 366)) return null;
  return { from, to };
}
export const inRange = (d: string, r: DateRange) => d >= r.from && d <= r.to;
