// ── Profile v5 (45.5), סקירה "הגעה לאימונים" ──────────────────────────────────
//
// Per PLAN week (Sunday, HANDOFF §5 "plan week = Sunday for the plan, compliance"):
// planned = the training days of the member's plan that week, attended = the distinct
// planned workouts their runs were matched to (activity_plan_matches), capped at planned.
// A week without a plan has no percentage and is left out of the averages ("compliance
// excludes the week", HANDOFF §6). The current week is partial and is drawn, but not
// averaged: two days into a week it would read as a collapse.
//
// A week that ended before the member joined (lib/athletes/joined) has no percentage either: its
// plan was not theirs. In the week they joined the days from that day on count, and an earlier one
// only when they did its workout.

export const ATTENDANCE_RANGE_WEEKS = [4, 12, 26] as const;

/** `?weeks=4|12|26`, else 12 (the shared range control's default, HANDOFF §4.1). */
export function attendanceWeeksParam(raw: string | null): number {
  const n = Number(raw);
  return (ATTENDANCE_RANGE_WEEKS as readonly number[]).includes(n) ? n : 12;
}

export interface AttendanceWeek { weekStart: string; planned: number; attended: number; pct: number | null; partial: boolean }

export interface AttendanceSeries {
  weeks: number;
  anchor: 'plan_week_sunday';
  series: AttendanceWeek[];
  averagePct: number | null;
  previousAveragePct: number | null;
}

/** The week's days (0 = Sunday) that were the member's; `done`: the days whose workout they did. Pure. */
export function attendanceDayCounts(joined: string | null, weekStart: string, done: ReadonlySet<number>): (dayOfWeek: number) => boolean {
  if (joined && addDays(weekStart, 6) < joined) return () => false;
  return (dayOfWeek) => !joined || addDays(weekStart, dayOfWeek) >= joined || done.has(dayOfWeek);
}

/** A matched workout's day, off its key (`day-2-part-1-main`, lib/plans/normalize-plan). null = the key does not say. */
export function dayOfWorkoutKey(key: string): number | null {
  const m = /^day-([0-6])-/.exec(key);
  return m ? Number(m[1]) : null;
}

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The 2·weeks Sundays ending at `currentWeek`, oldest first: the previous window, then the range. */
export function attendanceWeekStarts(currentWeek: string, weeks: number): string[] {
  return Array.from({ length: 2 * weeks }, (_, i) => addDays(currentWeek, -7 * (2 * weeks - 1 - i)));
}

const mean = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

export function attendanceSeries(opts: {
  currentWeek: string;
  weeks: number;
  planned: Map<string, number>;
  attended: Map<string, number>;
}): AttendanceSeries {
  const all = attendanceWeekStarts(opts.currentWeek, opts.weeks).map((weekStart): AttendanceWeek => {
    const planned = Math.max(0, opts.planned.get(weekStart) ?? 0);
    const attended = Math.min(planned, Math.max(0, opts.attended.get(weekStart) ?? 0));
    return { weekStart, planned, attended, pct: planned > 0 ? Math.round((attended / planned) * 100) : null, partial: weekStart === opts.currentWeek };
  });
  const averaged = (ws: AttendanceWeek[]) => mean(ws.filter((w) => w.pct != null && !w.partial).map((w) => w.pct as number));
  const previous = all.slice(0, opts.weeks);
  const series = all.slice(opts.weeks);
  return { weeks: opts.weeks, anchor: 'plan_week_sunday', series, averagePct: averaged(series), previousAveragePct: averaged(previous) };
}
