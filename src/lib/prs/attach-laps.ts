import { PR_BUCKETS, type RunActivityRow } from './pr-buckets';
import type { LapLike } from './best-segment';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { errorCode } from '@/lib/errors/swallowed';

/**
 * Fills in `laps` on the runs that could contain a PR segment.
 *
 * ── WHY A SECOND QUERY AND NOT JUST `select('…, laps')` ─────────────────────
 * `laps` is the second-heaviest column on the row (only gps_points is bigger):
 * ~3.5 KB per activity, and the Strava-shaped ones carry a nested athlete and
 * activity object on EVERY lap. The activity select it would ride along with is
 * the one the profile's whole stats payload is built from — totals, the weekly
 * table, the trend, the recent-runs list — and none of that wants laps. On the
 * measured history that select goes from 26 KB to 98 KB with laps in it, on a
 * route already flagged for latency.
 *
 * Narrowing it to the rows that can matter is most of the win: a run shorter than
 * the smallest bucket cannot contain a segment of any bucket's distance, and a
 * row with no laps stored has nothing to contribute (most don't yet — the laps
 * backfill drains on a cron).
 *
 * Best-effort by design. If this query fails the caller still gets whole-activity
 * PRs, which is what it had before segments existed — a slow or failing laps read
 * must not take the profile down with it.
 */
export async function attachLapsForPrs<T extends RunActivityRow & { id?: string }>(
  supabase: { from: (table: string) => any },
  athleteId: string,
  runs: T[],
): Promise<T[]> {
  const eligible = runs.some((r) => r.id && r.distance >= SMALLEST_BUCKET);
  if (!eligible) return runs;
  return applyPrLaps(runs, await loadPrLaps(supabase, athleteId));
}

const SMALLEST_BUCKET = Math.min(...PR_BUCKETS.map((b) => b.meters));

/**
 * The read half of attachLapsForPrs, which needs only the athlete: a route can
 * start it alongside the activities read instead of after it (the profile's stats,
 * lab 2026-10-17). Null when there is nothing to attach or the read failed.
 */
export async function loadPrLaps(
  supabase: { from: (table: string) => any },
  athleteId: string,
): Promise<Map<string, LapLike[]> | null> {
  const smallestBucket = SMALLEST_BUCKET;
  try {
    // Paged, and ordered by `id` to make the pages a stable partition. Only 31 of
    // the busiest athlete's runs carry laps today, well under PostgREST's
    // 1000-row ceiling, so this is not yet load-bearing — but the laps backfill
    // drains on a cron, which means the row count only grows, and the failure when
    // it crosses the line would be a PR that quietly stops using segments rather
    // than anything that looks like an error. See lib/supabase/paginate.ts.
    const data = await fetchAllRows<{ id: string; laps: LapLike[] | null }>((from, to) =>
      supabase
        .from('athlete_activities')
        // The count on page 0 sizes the walk: exactly the pages that exist (paginate.ts).
        .select('id, laps', from === 0 ? { count: 'exact' } : undefined)
        .eq('athlete_id', athleteId)
        .gte('distance', smallestBucket)
        .not('laps', 'is', null)
        .order('id')
        .range(from, to),
    );

    const byId = new Map<string, LapLike[]>();
    for (const row of data) {
      if (Array.isArray(row.laps) && row.laps.length > 0) byId.set(row.id, row.laps);
    }
    return byId.size ? byId : null;
  } catch (err) {
    console.warn('PR segments unavailable (laps not loaded):', errorCode(err));
    return null;
  }
}

/** The join half: the runs, with their laps where the read found any. */
export function applyPrLaps<T extends RunActivityRow & { id?: string }>(runs: T[], byId: Map<string, LapLike[]> | null): T[] {
  if (!byId || !runs.some((r) => r.id && r.distance >= SMALLEST_BUCKET)) return runs;
  return runs.map((r) => (r.id && byId.has(r.id) ? { ...r, laps: byId.get(r.id) } : r));
}
