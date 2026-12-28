import type { createServerClient } from '@/lib/supabase/server';
import { countsInTotals, km1 } from '@/lib/activities/period-totals';
import type { RunActivityRow } from '@/lib/prs/pr-buckets';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { activityLocalDateStr, israelToday } from '@/lib/utils';

/**
 * One athlete's km by calendar month or year, each run in the month of its own day (switch
 * `volume_by_run_day`). The rule and the qualifying run are lib/activities/period-totals', so the
 * current year's bar is the profile's "km this year" before rounding. The sum is rounded once.
 *
 * The runs themselves are read: a week's bucket no longer says on which side of a month's end it ran.
 */
export interface PeriodRow { weekStart: string; km: number; runs: number; durationSec: number; climbM: number }

/** The last `periods` months (`YYYY-MM`) or years (`YYYY`) up to Israel's today, oldest first. */
export function periodAxis(granularity: 'month' | 'year', periods: number, today: string): string[] {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  return Array.from({ length: periods }, (_, i) => {
    const back = periods - 1 - i;
    if (granularity === 'year') return String(year - back);
    const n = year * 12 + (month - 1) - back;
    return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`;
  });
}

type DayRow = RunActivityRow & { elevation_gain?: number | null };

export async function fetchVolumeByRunDay(
  supabase: ReturnType<typeof createServerClient>,
  opts: { athleteId: string; granularity: 'month' | 'year'; periods: number; now?: Date },
): Promise<PeriodRow[]> {
  const axis = periodAxis(opts.granularity, opts.periods, israelToday(opts.now));
  const since = opts.granularity === 'year' ? `${axis[0]}-01-01` : `${axis[0]}-01`;
  const rows = await fetchAllRows<DayRow>((from, to) =>
    supabase
      .from('athlete_activities')
      .select('start_time, distance, duration, activity_type, elevation_gain')
      .in('athlete_id', [opts.athleteId])
      .gte('start_time', since)
      .order('id')
      .range(from, to)
      .returns<DayRow[]>());

  const sums = new Map(axis.map((key) => [key, { meters: 0, runs: 0, seconds: 0, climb: 0 }]));
  for (const r of rows) {
    if (!countsInTotals(r) || !r.start_time || Number.isNaN(Date.parse(r.start_time.replace(' ', 'T')))) continue;
    // The run's own wall clock, never an instant: 23:50 on 31 December is December.
    const s = sums.get(activityLocalDateStr(r.start_time).slice(0, axis[0].length));
    if (!s) continue;
    s.meters += r.distance;
    s.runs += 1;
    s.seconds += r.duration || 0;
    s.climb += Number(r.elevation_gain) || 0;
  }
  return Array.from(sums, ([weekStart, s]) => ({
    weekStart, km: km1(s.meters), runs: s.runs, durationSec: s.seconds, climbM: Math.round(s.climb),
  }));
}
