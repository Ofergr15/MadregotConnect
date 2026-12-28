import { tellsWorkoutsApart } from '@/lib/plans/day-sessions';
import type { WeekBoard } from './week-board';

/**
 * A week as the website draws it, with the day's other workouts (`sameDay`, same-day.ts) as rows of their own. The
 * answers keep one row a date because the phones key by it; a table here does not have to. No `sameDay` = the very same
 * week back. For the browser: nothing here reads the database.
 */

type Dated = { date: string };
/** Every workout, each other one right after its day's own row. */
export function eachWorkout<W extends Dated>(rows: W[], others: W[] | undefined): W[] {
  if (!others?.length) return rows;
  return rows.flatMap((w) => [w, ...others.filter((o) => o.date === w.date)]);
}

interface Counts { plannedCount: number; completedCount: number; completionRate: number }
interface Week<W> extends Counts {
  workouts: W[];
  sameDay?: W[];
  all?: Counts;
  avgAccuracy?: number | null;
  gradedCount?: number;
}

/** The week with every workout in its rows, its counts and its accuracy. A day that is only shown is in the rows alone. */
export function wholeWeek<W extends Dated & { execution?: { score: number | null } | null }, T extends Week<W>>(week: T): T {
  if (!week.sameDay?.length) return week;
  const workouts = eachWorkout(week.workouts, week.sameDay);
  if (!week.all) return { ...week, workouts };
  const { plannedCount, completedCount, completionRate } = week.all;
  const more = week.sameDay.filter((o) => tellsWorkoutsApart(o.date)).flatMap((o) => (o.execution?.score != null ? [o.execution.score / 100] : []));
  const graded = week.gradedCount ?? 0;
  const gradedCount = graded + more.length;
  const sum = (week.avgAccuracy ?? 0) * graded + more.reduce((n, s) => n + s, 0);
  return { ...week, workouts, plannedCount, completedCount, completionRate, gradedCount, avgAccuracy: gradedCount ? sum / gradedCount : null };
}

/** Metres run in the day's other workouts. On a day that is only shown its row may already hold that very run. */
export function othersRanM(rows: Array<Dated & { sameDay?: Array<{ actualM: number | null }> }>): number {
  return rows.reduce((sum, w) => (tellsWorkoutsApart(w.date) ? (w.sameDay ?? []).reduce((n, o) => n + (o.actualM ?? 0), sum) : sum), 0);
}

/** Metres run in a trainee-home week: its workouts, and every run no workout claimed (a day's other workout is among them). */
export function weekRanM(week: { workouts: Array<Dated & { actualM: number | null; sameDay?: Array<{ actualM: number | null }> }>; unplanned?: Array<{ distanceM: number | null }> } | null | undefined): number {
  if (!week) return 0;
  return week.workouts.reduce((n, w) => n + (w.actualM ?? 0), week.unplanned ? week.unplanned.reduce((n, u) => n + (u.distanceM ?? 0), 0) : othersRanM(week.workouts));
}

/**
 * The week board with every workout as a row of its own, their counts in the tiles, and their runs no longer said as "not
 * planned" too. A day that is only shown is in the rows alone. No day with two: the very same board.
 */
export function boardOfAll(board: WeekBoard): WeekBoard {
  const others = board.workouts.flatMap((w) => w.sameDay ?? []);
  if (!others.length) return board;
  return {
    ...board,
    workouts: eachWorkout(board.workouts, others),
    totals: { ...board.totals, ...board.totals.all },
    ...(board.unplanned ? { unplanned: board.unplanned.filter((u) => !u.sameDay) } : {}),
  };
}
