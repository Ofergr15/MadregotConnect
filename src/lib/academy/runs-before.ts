import { unstable_cache } from 'next/cache';
import { createServerClient } from '@/lib/supabase/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
import { isRunActivityType } from '@/lib/prs/pr-buckets';

/**
 * What each trainee ran before a date, as sums: for the list of the academy, which says how much each of them ran in all.
 *
 * Every opening of it read every run they ever had, about 9,000 rows in nine reads, and that was half of its time (2.1.2027).
 * What is behind them hardly changes, so its sums are kept for half an hour; the runs since the date are read each time by the
 * route. So an old run that was removed, or a history that was only now brought in, reaches the totals within that time.
 *
 * Only sums are kept, never runs. A read that failed throws, and is not kept.
 */
export interface RunsBefore { km: number; runs: number; dur: number; last: string }

const KEPT_SEC = 1800;

async function read(ids: string[], before: string): Promise<Record<string, RunsBefore>> {
  const db = createServerClient();
  const rows = await fetchAllRows<{ athlete_id: string; distance: unknown; duration: unknown; start_time: string; activity_type: string | null }>((from, to) => db
    .from('athlete_activities')
    .select('athlete_id, distance, duration, start_time, activity_type').or(RUNS_ONLY_OR)
    .in('athlete_id', ids).lt('start_time', before)
    .order('start_time').order('id').range(from, to));
  const out: Record<string, RunsBefore> = {};
  for (const r of rows) {
    if (!isRunActivityType(r.activity_type)) continue;
    const a = (out[r.athlete_id] ??= { km: 0, runs: 0, dur: 0, last: r.start_time });
    a.km += Number(r.distance) || 0;
    a.runs += 1;
    a.dur += Number(r.duration) || 0;
    if (r.start_time > a.last) a.last = r.start_time;
  }
  return out;
}

const kept = unstable_cache(read, ['academy-runs-before-v1'], { revalidate: KEPT_SEC });

/** By athlete, in metres and seconds; nobody who did not run before it. `before`: a date, the same one all week, or nothing is found kept. */
export async function runsBefore(ids: string[], before: string): Promise<Record<string, RunsBefore>> {
  const sorted = [...ids].sort();
  try {
    return await kept(sorted, before);
  } catch (err) {
    // Outside a Next request (scripts, tests) there is no store, as in coach/roster.
    if (err instanceof Error && /incrementalCache missing/.test(err.message)) return read(sorted, before);
    throw err;
  }
}
