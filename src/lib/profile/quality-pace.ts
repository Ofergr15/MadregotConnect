import type { ParsedWorkout } from '@/lib/ai/types';
import { gradePlanBlocks, traceFromLaps } from '@/lib/academy/execution';
import { flattenPlannedSteps } from '@/lib/academy/segments';
import { normalizeStoredLaps } from '@/lib/garmin/laps';
import { activityLocalDateStr, activityWeekStart, MONDAY_WEEK, type WeekStartDay } from '@/lib/utils';

// ── Profile v5, התקדמות "קצב איכות" ────────────────────────────────────────────
//
// HANDOFF §5: "gradePlanBlocks holds block paces per run, but there is no rollup route."
// A quality run is one matched to an intervals / tempo / fartlek workout. Its quality
// distance and time are the plan's blocks as gradePlanBlocks located them on the stored
// laps — warm-up, cool-down, rest and recovery out, and a block the run ran out before
// (`truncated`) out. A period's pace is total time ÷ total distance over those blocks.
// `weeks=4` → per ACTIVITY week (Monday; Sunday when the request says `week=plan`, like every
// volume number); 12 / 26 → per month.

export const QUALITY_RANGE_WEEKS = [4, 12, 26] as const;
export function qualityWeeksParam(raw: string | null): number {
  const n = Number(raw);
  return (QUALITY_RANGE_WEEKS as readonly number[]).includes(n) ? n : 12;
}

export interface QualityRun { id: string; start_time: string; laps: unknown; workout: ParsedWorkout }
export interface QualityPoint { period: string; paceSecPerKm: number | null; km: number; runs: number }
export interface QualityPace {
  weeks: number;
  granularity: 'week' | 'month';
  series: QualityPoint[];
  averageSecPerKm: number | null;
  changeSecPerKm: number | null;
}

const SKIP = new Set(['warmup', 'cooldown', 'rest', 'recovery']);

/** The run's quality metres and seconds, or null when no block could be graded. */
export function qualityOfRun(run: QualityRun): { m: number; s: number } | null {
  const trace = traceFromLaps(normalizeStoredLaps(run.laps));
  if (!trace) return null;
  const report = gradePlanBlocks(flattenPlannedSteps(run.workout), trace);
  let m = 0, s = 0;
  for (const b of report.blocks) {
    if (SKIP.has(b.type) || b.truncated || !b.window || !b.actualPace) continue;
    const len = b.window.endM - b.window.startM;
    if (len <= 0) continue;
    m += len;
    s += (b.actualPace * len) / 1000;
  }
  return m > 0 ? { m, s } : null;
}

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The periods of the window ending `today`, oldest first. */
export function qualityPeriods(today: string, weeks: number, startDay: WeekStartDay = MONDAY_WEEK): string[] {
  if (weeks === 4) {
    const current = activityWeekStart(`${today}T12:00:00+00:00`, startDay);
    return Array.from({ length: 4 }, (_, i) => addDays(current, -7 * (3 - i)));
  }
  const first = addDays(today, -7 * weeks + 1).slice(0, 7);
  const out: string[] = [];
  for (let [y, m] = first.split('-').map(Number); `${y}-${String(m).padStart(2, '0')}` <= today.slice(0, 7); m === 12 ? (y++, m = 1) : m++) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
  }
  return out;
}

export function qualityPace(runs: QualityRun[], opts: { today: string; weeks: number; startDay?: WeekStartDay }): QualityPace {
  const granularity = opts.weeks === 4 ? 'week' : 'month';
  const periods = qualityPeriods(opts.today, opts.weeks, opts.startDay);
  const since = granularity === 'week' ? periods[0] : addDays(opts.today, -7 * opts.weeks + 1);
  const acc = new Map(periods.map((p) => [p, { m: 0, s: 0, runs: 0 }]));
  for (const r of runs) {
    const day = activityLocalDateStr(r.start_time);
    if (day < since || day > opts.today) continue;
    const key = granularity === 'week' ? activityWeekStart(r.start_time, opts.startDay) : day.slice(0, 7);
    const a = acc.get(key);
    const q = a ? qualityOfRun(r) : null;
    if (!a || !q) continue;
    a.m += q.m; a.s += q.s; a.runs += 1;
  }
  const series = periods.map((period) => {
    const a = acc.get(period)!;
    return { period, paceSecPerKm: a.m > 0 ? Math.round((a.s / a.m) * 1000) : null, km: Math.round(a.m / 100) / 10, runs: a.runs };
  });
  const tm = [...acc.values()].reduce((x, a) => x + a.m, 0);
  const ts = [...acc.values()].reduce((x, a) => x + a.s, 0);
  const shown = series.filter((p) => p.paceSecPerKm != null);
  return {
    weeks: opts.weeks,
    granularity,
    series,
    averageSecPerKm: tm > 0 ? Math.round((ts / tm) * 1000) : null,
    changeSecPerKm: shown.length >= 2 ? shown[shown.length - 1].paceSecPerKm! - shown[0].paceSecPerKm! : null,
  };
}
