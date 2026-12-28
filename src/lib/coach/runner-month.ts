/**
 * One club runner's month for staff (TP-VS-MADREGOT §2 rank 3, F-09): every day of the plan
 * weeks the month touches, planned vs done, coloured the way the team grid and the trainee
 * board colour a session, with a totals line per week and a count line for the month.
 *
 * The academy has this already (`api/academy/month` + `MonthBoard`), graded per trainee
 * with the academy's own weeks. This is the same picture for a club runner, graded the way
 * the roster and the compliance grid grade them: `loadGradedWeeks` (the runner's own week,
 * else the club's shared week on their pack lane, then `assessWeek`), and the cells are
 * `runnerCells` — so a day cannot be green here and red on the grid.
 *
 *  - The grid is whole weeks, Sunday first (plan weeks), so a row never starts mid-week;
 *    days outside the month carry `inMonth: false`.
 *  - Week totals: planned km from the week's sessions, done km from every run of that week
 *    (an extra run on a rest day counts; it is km the runner ran). A ride is no run (isRunType).
 *  - `runs` of a day: every run dated that day, earliest first, and the run its session was matched to when that one is
 *    of another day. The id is the one /api/activities/details takes. Two recordings of one run are one.
 *  - Packs that were read and are not clear by their goals: what was run is grey, and counts as done.
 *  - Plans, packs, runs or matches that were not read throw: never "nothing planned" or "no runs". (Academy settings, the
 *    pace band and availability fall back to their defaults, as on the grid: a colour can differ, no day goes missing.)
 *    From the first week of the rule on (club-week-from.ts), who has no club week (a youth, an academy trainee with no pack)
 *    is graded on their own week alone, as on the grid. A week before it, or with no first week set: on the club's too.
 *  - With `numbers` (switch `native_month_plan_vs_run`) a planned day and each of its other workouts also carry their planned and
 *    run time and pace, and each run its time and pace, for this viewer (runner-month-numbers.ts). Without it: none of them.
 *  - The month line counts only the month's own days, up to today.
 *
 * Read for ONE runner. The caller passes the id only after checking it against the staff
 * scope; the reads are scoped to that one id (`scope: new Set([id])`).
 */

import { breakDays, breakFields, type BreakType } from '@/lib/athletes/away';
import type { createServerClient } from '@/lib/supabase/server';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import type { ComplianceColor } from '@/lib/academy/compliance';
import type { WorkoutAdherence } from '@/lib/academy/adherence';
import { isRunType } from '@/lib/activities/sport';
import { loadGradedWeeks, type GradedRunner } from './graded-weeks-server';
import { pastCounts, runnerCells, type GridCell } from './team-grid';
import type { Availability } from './attention';
import { runNumbers, runsShown, sessionNumbers, type NumbersViewer, type RunNumbers, type RunShown, type SessionNumbers } from './runner-month-numbers';

type Db = ReturnType<typeof createServerClient>;

export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** One run to open: athlete_activities.id, and its km (null when it has none, a treadmill run for one). */
export interface MonthRun extends RunNumbers { id: string; km: number | null }

export interface MonthCell extends GridCell, SessionNumbers {
  /** Empty = no run. Two runs on one day: both. */
  runs: MonthRun[];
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
  /** Planned non-optional sessions in the week / of them done (any colour but red and grey, or run in a week with no grade). */
  sessions: number;
  done: number;
}

export interface RunnerMonthPayload {
  runner: { id: string; name: string; avatarUrl: string | null; pack: string | null; squad: number | null; availability: Availability; availabilityFrom?: string; availabilityUntil?: string | null; breakType?: BreakType };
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

/** The runs to open from one day (see the top). Pure. */
export function dayRuns(date: string, workouts: WorkoutAdherence[], runs: GradedRunner['runs'], shown?: (id: string) => RunShown): MonthRun[] {
  const matched = new Set(workouts.filter((w) => w.date === date && w.actual).map((w) => w.actual!.id));
  return runs.filter((r) => r.date === date || matched.has(r.id))
    .sort((a, b) => a.start.localeCompare(b.start))
    .map((r) => ({ id: r.id, km: r.distance > 0 ? round1(r.distance / 1000) : null, ...(shown ? runNumbers(r, shown) : {}) }));
}

/** The cells with the numbers of their own workouts, each found as gridCells finds it. Pure. */
function withNumbers(cells: GridCell[], weeks: GradedRunner['weeks'], today: string, shown: (id: string) => RunShown): GridCell[] {
  const weekOf = (date: string) => weeks.find((g) => g.week === planWeekStartOf(date));
  return cells.map((c) => {
    const g = weekOf(c.date);
    if (!g || c.kind !== 'planned') return c;
    const onDay = g.adh.workouts.filter((w) => w.date === c.date);
    const own = onDay.find((w) => !w.planned.optional) ?? onDay[0];
    const others = (g.others ?? []).filter((w) => w.date === c.date);
    return {
      ...c,
      ...(own ? sessionNumbers(own, g, today, shown) : {}),
      ...(c.sameDay ? { sameDay: c.sameDay.map((o, i) => (others[i] ? { ...o, ...sessionNumbers(others[i], g, today, shown) } : o)) } : {}),
    };
  });
}

/** Every prescribed session of these days: a day's second workout too, but for one that could not be judged. */
const plannedCells = (cells: GridCell[]): GridCell[] => cells
  .flatMap((c) => [c, ...(c.sameDay ?? []).filter((x) => !x.notJudged)])
  .filter((c) => c.kind === 'planned' && !c.optional);

/** The weeks as rows of cells, with their totals. Pure. */
export function monthWeeks(
  month: string,
  today: string,
  weeks: string[],
  cells: GridCell[],
  runs: Array<{ date: string; distance: number }>,
  runsOf: (date: string) => MonthRun[] = () => [],
  /** Days run in a week with no grade (team-grid runnerCells): grey, and done. */
  ungraded: ReadonlySet<string> = new Set(),
): MonthWeek[] {
  const byDate = new Map(cells.map((c) => [c.date, c]));
  return weeks.map((week) => {
    const end = addDaysToDateStr(week, 6);
    const days = Array.from({ length: 7 }, (_, i) => {
      const date = addDaysToDateStr(week, i);
      const c = byDate.get(date)!;
      return { ...c, runs: runsOf(date), inMonth: date.startsWith(month), today: date === today };
    });
    const planned = plannedCells(days);
    const meters = runs.filter((r) => r.date >= week && r.date <= end && r.distance > 0).reduce((t, r) => t + r.distance, 0);
    return {
      week,
      days,
      plannedKm: round1(planned.reduce((t, d) => t + (d.plannedKm ?? 0), 0)),
      doneKm: round1(meters / 1000),
      sessions: planned.length,
      done: planned.filter((d) => ungraded.has(d.date) || (d.color != null && d.color !== 'red' && d.color !== 'grey')).length,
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
  opts: { athleteId: string; month?: string | null; scope: Set<string> | null; now?: Date; /** The caller may know what kind of break it is. */ kind?: boolean; /** Time and pace too, as this viewer may see them. */ numbers?: NumbersViewer },
): Promise<RunnerMonthPayload | null> {
  if (opts.scope && !opts.scope.has(opts.athleteId)) return null;
  const today = israelToday(opts.now);
  const month = opts.month && MONTH_RE.test(opts.month) ? opts.month : today.slice(0, 7);
  const weeks = monthPlanWeeks(month);
  const graded = await loadGradedWeeks(db, { weeks, runsTo: today, scope: new Set([opts.athleteId]), strict: true, ...(opts.numbers ? { paces: true } : {}) });
  const r = graded[0];
  if (!r) return null;

  const days: string[] = [];
  for (const w of weeks) for (let i = 0; i < 7; i++) days.push(addDaysToDateStr(w, i));
  const workouts = r.weeks.flatMap((g) => [...g.adh.workouts, ...(g.others ?? [])]);
  const runs = r.runs.filter((x) => isRunType(x.activityType));
  const shown = opts.numbers
    ? await runsShown(db, opts.numbers, r.id, [...runs.map((x) => x.id), ...workouts.flatMap((w) => (w.actual ? [w.actual.id] : []))])
    : undefined;
  const { cells: plain, ungraded } = runnerCells(days, today, r.weeks, runs);
  const cells = shown ? withNumbers(plain, r.weeks, today, shown) : plain;
  const rows = monthWeeks(month, today, weeks, cells, runs, (date) => dayRuns(date, workouts, runs, shown), ungraded);
  const inMonth = cells.filter((c) => c.date.startsWith(month));
  const monthRuns = runs.filter((x) => x.date.startsWith(month) && x.distance > 0);
  return {
    runner: { id: r.id, name: r.name, avatarUrl: r.avatarUrl, pack: r.pack, squad: r.squad, availability: r.availability, ...(opts.kind ? breakFields(r.break) : breakDays(r.break)) },
    month,
    today,
    weeks: rows,
    summary: pastCounts(inMonth, today),
    plannedKm: round1(plannedCells(inMonth).reduce((t, c) => t + (c.plannedKm ?? 0), 0)),
    doneKm: round1(monthRuns.reduce((t, x) => t + x.distance, 0) / 1000),
  };
}
