/**
 * One club runner's month for staff (TP-VS-MADREGOT §2 rank 3, F-09): every day of the plan
 * weeks the month touches, planned vs done, coloured the way the team grid and the trainee
 * board colour a session, with a totals line per week and a count line for the month.
 *
 * The academy has this already (`api/academy/month` + `MonthBoard`), graded per trainee
 * with the academy's own weeks. This is the same picture for a club runner, graded the way
 * the roster and the compliance grid grade them: `loadGradedWeeks` (the runner's own week,
 * else the club's shared week on their pack lane, then `assessWeek`), and the cells are
 * `gridCells` — so a day cannot be green here and red on the grid.
 *
 *  - The grid is whole weeks, Sunday first (plan weeks), so a row never starts mid-week;
 *    days outside the month carry `inMonth: false`.
 *  - Week totals: planned km from the week's sessions, done km from every run of that week
 *    (an extra run on a rest day counts; it is km the runner ran).
 *  - The month line counts only the month's own days, up to today.
 *
 * Read for ONE runner. The caller passes the id only after checking it against the staff
 * scope; the reads are scoped to that one id (`scope: new Set([id])`).
 */

import type { createServerClient } from '@/lib/supabase/server';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import type { ComplianceColor } from '@/lib/academy/compliance';
import { loadGradedWeeks } from './graded-weeks-server';
import { gridCells, pastCounts, type GridCell } from './team-grid';
import type { Availability } from './attention';

type Db = ReturnType<typeof createServerClient>;

export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface MonthCell extends GridCell {
  inMonth: boolean;
  today: boolean;
}

export interface MonthWeek {
  /** The plan week's Sunday. */
  week: string;
  days: MonthCell[];
  /** Sum of the week's planned sessions' km (optional sessions left out), or 0. */
  plannedKm: number;
  /** Every run of the week, km, one decimal. */
  doneKm: number;
  /** Planned non-optional sessions in the week / of them done (any colour but red and grey). */
  sessions: number;
  done: number;
}

export interface RunnerMonthPayload {
  runner: { id: string; name: string; avatarUrl: string | null; pack: string | null; squad: number | null; availability: Availability };
  month: string;
  today: string;
  weeks: MonthWeek[];
  /** The month's planned sessions up to today, by colour. */
  summary: Record<ComplianceColor, number>;
  plannedKm: number;
  doneKm: number;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** The Sunday plan weeks the month touches, oldest first (4 to 6). Pure. */
export function monthPlanWeeks(month: string): string[] {
  const [y, m] = month.split('-').map(Number);
  const first = `${month}-01`;
  const last = `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
  const weeks: string[] = [];
  for (let w = planWeekStartOf(first); w <= last; w = addDaysToDateStr(w, 7)) weeks.push(w);
  return weeks;
}

/** The weeks as rows of cells, with their totals. Pure. */
export function monthWeeks(
  month: string,
  today: string,
  weeks: string[],
  cells: GridCell[],
  runs: Array<{ date: string; distance: number }>,
): MonthWeek[] {
  const byDate = new Map(cells.map((c) => [c.date, c]));
  return weeks.map((week) => {
    const end = addDaysToDateStr(week, 6);
    const days = Array.from({ length: 7 }, (_, i) => {
      const date = addDaysToDateStr(week, i);
      const c = byDate.get(date)!;
      return { ...c, inMonth: date.startsWith(month), today: date === today };
    });
    const planned = days.filter((d) => d.kind === 'planned' && !d.optional);
    const meters = runs.filter((r) => r.date >= week && r.date <= end && r.distance > 0).reduce((t, r) => t + r.distance, 0);
    return {
      week,
      days,
      plannedKm: round1(planned.reduce((t, d) => t + (d.plannedKm ?? 0), 0)),
      doneKm: round1(meters / 1000),
      sessions: planned.length,
      done: planned.filter((d) => d.color != null && d.color !== 'red' && d.color !== 'grey').length,
    };
  });
}

/**
 * The month for one runner, or null when the id is not a roster member (or is outside
 * `scope`). `scope` is the caller's staff scope; the route has already refused an id
 * outside it, this is the second lock.
 */
export async function computeRunnerMonth(
  db: Db,
  opts: { athleteId: string; month?: string | null; scope: Set<string> | null; now?: Date },
): Promise<RunnerMonthPayload | null> {
  if (opts.scope && !opts.scope.has(opts.athleteId)) return null;
  const today = israelToday(opts.now);
  const month = opts.month && MONTH_RE.test(opts.month) ? opts.month : today.slice(0, 7);
  const weeks = monthPlanWeeks(month);
  const graded = await loadGradedWeeks(db, { weeks, runsTo: today, scope: new Set([opts.athleteId]) });
  const r = graded[0];
  if (!r) return null;

  const days: string[] = [];
  for (const w of weeks) for (let i = 0; i < 7; i++) days.push(addDaysToDateStr(w, i));
  const cells = gridCells(days, today, r.weeks.flatMap((g) => g.adh.workouts), r.runs);
  const rows = monthWeeks(month, today, weeks, cells, r.runs);
  const inMonth = cells.filter((c) => c.date.startsWith(month));
  const monthRuns = r.runs.filter((x) => x.date.startsWith(month) && x.distance > 0);
  return {
    runner: { id: r.id, name: r.name, avatarUrl: r.avatarUrl, pack: r.pack, squad: r.squad, availability: r.availability },
    month,
    today,
    weeks: rows,
    summary: pastCounts(inMonth, today),
    plannedKm: round1(inMonth.filter((c) => c.kind === 'planned' && !c.optional).reduce((t, c) => t + (c.plannedKm ?? 0), 0)),
    doneKm: round1(monthRuns.reduce((t, x) => t + x.distance, 0) / 1000),
  };
}
