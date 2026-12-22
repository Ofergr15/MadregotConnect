/**
 * The web screen's half of GET /api/coach/athlete/[id]/month (TP §2 rank 3, F-09): pure
 * shaping only, no I/O. The route grades every day (lib/coach/runner-month.ts); this only
 * decides how a cell reads and which counts the month line shows. Nothing here adds a
 * field the route did not send.
 */

import type { ComplianceColor } from '@/lib/academy/compliance';
import type { MonthCell, RunnerMonthPayload } from './runner-month';

export type { MonthCell, MonthWeek, RunnerMonthPayload } from './runner-month';

/** The colours in the order the month line and the legend list them. */
export const MONTH_COLORS: readonly ComplianceColor[] = ['green', 'yellow', 'orange', 'red', 'grey'];

export const MONTH_ROUTE_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** `/api/coach/athlete/<id>/month[?month=YYYY-MM]` — a bad month is left out (the route answers with this month). */
export function monthKey(athleteId: string, month: string | null): string {
  const base = `/api/coach/athlete/${encodeURIComponent(athleteId)}/month`;
  return month && MONTH_ROUTE_RE.test(month) ? `${base}?month=${month}` : base;
}

/** What a cell is, for its look and its label: a planned session's colour, a run with no session, or nothing. */
export type CellTone = ComplianceColor | 'unplanned' | 'rest';

export function cellTone(c: Pick<MonthCell, 'kind' | 'color'>): CellTone {
  if (c.kind === 'planned') return c.color ?? 'grey';
  return c.kind === 'unplanned' ? 'unplanned' : 'rest';
}

/** "12.3" — one decimal, no trailing ".0". */
export function km(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '0';
  const r = Math.round(n * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

/** The month line's colour counts, only the non-zero ones, in MONTH_COLORS order. */
export function summaryChips(summary: RunnerMonthPayload['summary']): Array<{ color: ComplianceColor; n: number }> {
  return MONTH_COLORS.map((color) => ({ color, n: summary[color] ?? 0 })).filter((x) => x.n > 0);
}

/** Planned sessions in the month up to today (every colour). */
export function plannedSoFar(summary: RunnerMonthPayload['summary']): number {
  return MONTH_COLORS.reduce((t, c) => t + (summary[c] ?? 0), 0);
}

/** "14" from "2026-12-14". */
export function dayNumber(date: string): number {
  return Number(date.slice(8, 10));
}

/** Where a status turns into the screen's words. 404 = the flag is off (or no such runner). */
export function monthErrorKey(status: number | undefined): 'off' | 'forbidden' | 'staffOnly' | 'failed' {
  if (status === 404) return 'off';
  if (status === 403) return 'forbidden';
  if (status === 401) return 'staffOnly';
  return 'failed';
}
