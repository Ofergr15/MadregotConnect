/**
 * YEAR / MONTH TOTALS — one rule for every km and run count (round 9, task 256).
 *
 * The profile, the stat tiles (/api/athletes/summary), the monthly leaderboard and the
 * most-improved champion each counted "this month" / "this year" their own way: a 5-type run list
 * with no duration check in two of them, the 7-type `filterQualifyingRuns` in the others, a
 * start_time prefix here and an instant read there, and two with no upper bound (a future-dated row
 * counted). They now all go through this file:
 *
 *   countsInTotals   the qualifying run: filterQualifyingRuns (distance > 0, duration > 0, a run
 *                    type or no type at all)
 *   activityMonth    the run's own month, from its wall clock (activityLocalDateStr) — the
 *                    activity anchor: a 23:50 run on 31 Dec is December, a 00:10 run on 1 Jan is
 *                    January, whatever the DST offset or the server's clock
 *   currentPeriod    "this year / this month" = Israel's calendar today (israelToday)
 *   periodTotals     metres + runs inside one year or one month, both ends bounded
 *
 * Callers keep their own display rounding (whole km on the profile's year row, one decimal on
 * month tiles) but round the SUM once, never per run.
 */
import { filterQualifyingRuns, type RunActivityRow } from '@/lib/prs/pr-buckets';
import { activityLocalDateStr, israelToday } from '@/lib/utils';

export type Period = { year: number } | { month: string };

/** The one qualifying-run rule for totals (same as the PR buckets, the km table and the volume RPC). */
export function countsInTotals<T extends RunActivityRow>(a: T): boolean {
  return filterQualifyingRuns([a]).length === 1;
}

/** YYYY-MM of the run's own wall clock. */
export function activityMonth(startTime: string): string {
  return activityLocalDateStr(startTime).slice(0, 7);
}

/** "This year" and "this month" in Israel right now. */
export function currentPeriod(now: Date = new Date()): { year: number; month: string; today: string } {
  const today = israelToday(now);
  return { year: Number(today.slice(0, 4)), month: today.slice(0, 7), today };
}

function inPeriod(startTime: string, p: Period): boolean {
  const m = activityMonth(startTime);
  return 'year' in p ? m.slice(0, 4) === String(p.year) : m === p.month;
}

/** Metres and qualifying runs inside the period. Rows with an unreadable start_time are skipped. */
export function periodTotals<T extends RunActivityRow>(acts: T[], p: Period): { meters: number; runs: number } {
  let meters = 0;
  let runs = 0;
  for (const a of filterQualifyingRuns(acts)) {
    if (!a.start_time || Number.isNaN(Date.parse(a.start_time.replace(' ', 'T')))) continue;
    if (!inPeriod(a.start_time, p)) continue;
    meters += a.distance;
    runs += 1;
  }
  return { meters, runs };
}

/** Per-athlete totals for a board, one pass. */
export function periodTotalsByAthlete<T extends RunActivityRow & { athlete_id: string }>(acts: T[], p: Period): Map<string, { meters: number; runs: number }> {
  const out = new Map<string, { meters: number; runs: number }>();
  for (const a of acts) {
    const t = periodTotals([a], p);
    if (!t.runs) continue;
    const cur = out.get(a.athlete_id) ?? { meters: 0, runs: 0 };
    cur.meters += t.meters;
    cur.runs += t.runs;
    out.set(a.athlete_id, cur);
  }
  return out;
}

export const kmWhole = (meters: number) => Math.round(meters / 1000);
export const km1 = (meters: number) => Math.round(meters / 100) / 10;
