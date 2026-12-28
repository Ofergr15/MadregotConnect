import type { createServerClient } from '@/lib/supabase/server';
import { filterQualifyingRuns, PR_RUN_TYPES, type RunActivityRow } from '@/lib/prs/pr-buckets';
import { fetchAllRows, PAGE_SIZE } from '@/lib/supabase/paginate';
import { activityWeekStart, MONDAY_WEEK, toISODate, type WeekStartDay } from '@/lib/utils';

/**
 * Weekly km per athlete, bucketed from the activities themselves.
 *
 * ── WHY NOT weekly_km_snapshots ──────────────────────────────────────────────
 * Because its `week_start` anchor CHANGED mid-history and its old rows were never
 * re-keyed. Measured on production: of 359 snapshot rows, 255 are Monday-anchored
 * (everything before 2026-08-09) and the rest Sunday-anchored, so an axis built by
 * collecting the distinct `week_start` values — which is what both volume charts
 * did — comes back holding BOTH:
 *
 *   2026-08-03(Mon) 2026-08-09(Sun) 2026-08-10(Mon) 2026-08-16(Sun)
 *   2026-08-17(Mon) 2026-08-23(Sun) 2026-08-30(Sun) 2026-09-06(Sun)
 *
 * Eight columns for six weeks, three of them overlapping their neighbour by six
 * days. One athlete who has run 175-185 km every week since March was drawn as
 * `179.3  72.3  52.2  177.8  0  182.7  174.5  93.3` — two collapses and a rest
 * week they never took, on the screen a coach uses to decide who is overtrained.
 * The stray zero rows are real too: 95 of the 359 have `runs: 0`, written by a
 * snapshot pass whose window no longer lined up with the row it was updating.
 *
 * Re-keying the table would need a migration applied by hand, and would still be
 * recomputed from these same activities — so read the activities. Same call, for
 * the same reason, as `buildKmTable` in profile-stats.ts, and it means the km
 * table, the two volume charts, the leaderboards and the streak now all agree on
 * where a week starts.
 *
 * The axis is GENERATED from the current week backwards rather than read off the
 * data, so a week with no runs is a visible zero instead of a gap that silently
 * shortens the chart and hides a rest week.
 *
 * Weeks are Monday-anchored (`activityWeekStart`), so a column here is the same
 * seven days Garmin and Strava report — which is the whole point: this chart is
 * read next to a watch. `currentWeekStart` must therefore come from
 * `getActivityWeekStart`, never from a plan week — unless the request said `week=plan`
 * (lib/week-choice.ts), and then a Sunday `currentWeekStart` and `startDay: SUNDAY_WEEK`
 * go together: one without the other matches no bucket and reads zero.
 */

export interface WeekBucket {
  weekStart: string;
  meters: number;
  runs: number;
  seconds: number;
  /** Elevation gain, metres (the weekly chart's climb metric). */
  climbM: number;
}

/** Rows this needs, which is `RunActivityRow` plus who ran it. */
type VolumeRow = RunActivityRow & { athlete_id: string; elevation_gain?: number | null };

/**
 * Supabase caps a select at 1000 rows (PostgREST `db-max-rows`) and returns the
 * truncation as a successful response, so a query that outgrows it under-reports
 * silently — the exact failure this file exists to stop. Measured: the 25-athlete
 * roster over 26 weeks is 2772 activities, and even the 8-week default is 900,
 * close enough that one new member would start eating weeks off the chart.
 */
// Paging itself lives in fetchAllRows (lib/supabase/paginate.ts, PAGE_SIZE = 1000).

/** The `weeks` week-starts ending with `currentWeekStart`, oldest first. */
export function weekAxis(currentWeekStart: string, weeks: number): string[] {
  const cur = new Date(`${currentWeekStart}T00:00:00`);
  const out: string[] = [];
  for (let i = weeks - 1; i >= 0; i--) {
    const d = new Date(cur);
    d.setDate(d.getDate() - i * 7);
    out.push(toISODate(d));
  }
  return out;
}

export async function fetchWeeklyVolume(
  supabase: ReturnType<typeof createServerClient>,
  opts: {
    athleteIds: string[]; weeks: number; currentWeekStart: string;
    /**
     * The week boundary to bucket on — one athlete's own preference
     * (migration 119), and only ever passed when the caller is drawing ONE
     * athlete's own history. Multi-athlete callers never pass a member's preference (a
     * chart with a column per member has to use one window), only the request's
     * `week=plan`, which is the same window for everybody on it.
     */
    startDay?: WeekStartDay;
  },
): Promise<{ weeks: string[]; byAthlete: Map<string, WeekBucket[]> }> {
  const startDay = opts.startDay ?? MONDAY_WEEK;
  const axis = weekAxis(opts.currentWeekStart, opts.weeks);
  const byAthlete = new Map<string, WeekBucket[]>();
  const blank = () => axis.map((weekStart) => ({ weekStart, meters: 0, runs: 0, seconds: 0, climbM: 0 }));
  for (const id of opts.athleteIds) byAthlete.set(id, blank());
  if (opts.athleteIds.length === 0 || axis.length === 0) return { weeks: axis, byAthlete };

  const index = new Map(axis.map((w, i) => [w, i]));
  const add = (athleteId: string, weekKey: string, meters: number, runs: number, seconds: number, climbM: number) => {
    const i = index.get(weekKey);
    if (i == null) return; // a run in the current week but after the axis ends
    const bucket = byAthlete.get(athleteId);
    if (!bucket) return;
    bucket[i].meters += meters;
    bucket[i].runs += runs;
    bucket[i].seconds += seconds;
    bucket[i].climbM += climbM;
  };

  // One round trip: the database does the bucketing (migration 206). Any error —
  // most likely the function not pasted yet — falls through to the paged read,
  // which is the reference behaviour the RPC is pinned against.
  const grouped = await volumeBucketsRpc(supabase, opts.athleteIds, axis[0], startDay);
  if (grouped) {
    for (const g of grouped) {
      add(g.athlete_id, String(g.week_start).slice(0, 10), Number(g.meters) || 0, Number(g.runs) || 0,
        Number(g.seconds) || 0, Number(g.climb_m) || 0);
    }
    return { weeks: axis, byAthlete };
  }

  // `.order('id')` so the pages are a stable partition. Without a deterministic
  // sort, PostgREST is free to return rows in any order per request and a paged
  // walk can repeat one row and skip another — which here would show up as a
  // wrong kilometre total, not an error. fetchAllRows reads page 0 alone and,
  // only when it comes back full, the rest in parallel waves rather than one
  // serial trip per thousand rows.
  const rows = await fetchAllRows<VolumeRow>((from, to) =>
    supabase
      .from('athlete_activities')
      .select('athlete_id, start_time, distance, duration, activity_type, elevation_gain')
      .in('athlete_id', opts.athleteIds)
      .gte('start_time', axis[0])
      .order('id')
      .range(from, to)
      .returns<VolumeRow[]>());

  for (const r of filterQualifyingRuns(rows)) {
    // The week key comes from the date STRING, never from an instant:
    // `start_time` is wall clock stored as UTC, so reading it as an instant
    // pushes a 21:30 Saturday run into the next week.
    add(r.athlete_id, activityWeekStart(r.start_time, startDay), r.distance, 1, r.duration || 0,
      Number((r as { elevation_gain?: number | null }).elevation_gain) || 0);
  }

  return { weeks: axis, byAthlete };
}

interface BucketRow {
  athlete_id: string; week_start: string; meters: number | string; runs: number | string;
  seconds: number | string; climb_m: number | string;
}

/**
 * weekly_volume_buckets (migration 206), or null when it can't answer — missing
 * function, error, or a throw — so the caller falls back to the paged read.
 * Its output is at most athletes × weeks rows — one trip for every caller but a
 * year-long roster, which takes two.
 */
async function volumeBucketsRpc(
  supabase: ReturnType<typeof createServerClient>,
  athleteIds: string[], since: string, startDay: WeekStartDay,
): Promise<BucketRow[] | null> {
  if (rpcMissing || typeof (supabase as { rpc?: unknown }).rpc !== 'function') return null;
  try {
    // Paged like any select: a year of a 25-athlete roster is 1300 buckets, over the
    // cap. (athlete_id, week_start) is the GROUP BY key, so it is a total order.
    const data = await fetchAllRows<BucketRow>((from, to) =>
      supabase
        .rpc('weekly_volume_buckets', {
          p_athlete_ids: athleteIds, p_since: since, p_start_day: startDay, p_run_types: [...PR_RUN_TYPES],
        })
        .order('athlete_id')
        .order('week_start')
        .range(from, to) as unknown as PromiseLike<{ data: BucketRow[] | null; error: unknown }>);
    return data;
  } catch (err) {
    // Not pasted yet: stop paying a wasted trip on every call for the life of this
    // instance. A cold start (or a deploy) tries again.
    const code = (err as { code?: string } | null)?.code;
    if (code === 'PGRST202' || code === '42883') rpcMissing = true;
    return null;
  }
}

let rpcMissing = false;
/** Tests only: forget a cached "function missing". */
export function resetVolumeRpcProbe(): void { rpcMissing = false; }
