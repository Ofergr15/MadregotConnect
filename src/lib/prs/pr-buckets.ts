/**
 * PR-bucket definitions + detection — the SINGLE source of truth for "which
 * distance bucket does this run qualify for". Shared by GET /api/athletes/prs
 * (display: fastest qualifying run per bucket) and the badge award engine's
 * `pr_bucket` rule_type (059_badges.sql: first_5k/first_10k/first_hm/first_fm
 * — award the moment a bucket is EVER hit). Changing the tolerance window or
 * run-type filter here changes both consistently — do not duplicate this math
 * elsewhere (see award-engine.ts).
 *
 * Distance bests use a tolerance window so real-world runs (never exactly
 * 5.00km) still count as a "5K effort".
 */
import { isRunType, isUnmeasuredRunType, RUN_TYPES, UNMEASURED_RUN_TYPES as SHARED_UNMEASURED } from '@/lib/activities/sport';
import { bestSegmentSeconds, type LapLike, FASTEST_PLAUSIBLE_PACE_SEC_PER_KM } from './best-segment';
import { isExcluded, type PrExclusions } from './exclusions-store';

export interface PrBucket {
  key: string;
  label: string;
  meters: number;
  /**
   * How far OVER the bucket distance a whole run may be and still supply its
   * time, as a fraction. Generous: the run genuinely covered the distance, and
   * scaling 5.3 km down to 5 km reports a pace that was actually held.
   */
  over: number;
  /**
   * How far UNDER it may be — deliberately much tighter, and not the same
   * quantity as `over` at all.
   *
   * Scaling a SHORT run up invents distance the athlete never ran, at their
   * average pace, on exactly the stretch where nobody holds average pace: a
   * 41.2 km run in 2:54:45 came out as a "2:58:57 marathon" that has no
   * finishing kilometre in it, and best-segment.ts states the opposite
   * principle for the segment path ("a number presented as a 10K time should be
   * 10 km that were actually run consecutively"). 1% is the scale of GPS
   * distance error, which is the only thing the low side is here to forgive —
   * a watch reading 4.96 km on a measured 5 km, not a session that stopped
   * short. Measured over the club's 2,300 stored runs, tightening from the old
   * proportional window moved two half-marathon bests (both correctly slower)
   * and emptied no bucket for anyone.
   */
  under: number;
}

export const PR_BUCKETS: PrBucket[] = [
  { key: '5k', label: '5K', meters: 5000, over: 0.06, under: 0.01 }, // 4.95–5.30 km
  { key: '10k', label: '10K', meters: 10000, over: 0.05, under: 0.01 }, // 9.9–10.5 km
  { key: 'hm', label: 'Half Marathon', meters: 21097, over: 0.04, under: 0.01 }, // ~20.89–21.94 km
  { key: 'fm', label: 'Marathon', meters: 42195, over: 0.03, under: 0.01 }, // ~41.77–43.46 km
];

// Runs only — exclude walks/other; matches the sync-time run-type filter.
//
// `street_running` and `indoor_running` are here because the ingest side accepts
// them (garmin/sync-activities and garmin/history-backfill both list them) and this
// list did not. A run of either type was therefore stored, shown on the activities
// screen and posted to the club feed, and then silently excluded from weekly km,
// PRs, the leaderboards, the standings, coach pulse and challenges — the exact
// "the number on the app doesn't match my watch" report that keeps coming in. Only
// 18 rows in prod carry these types today, but the divergence would recur forever.
// This list and the two ingest lists have to be read as one thing.
/** The shared run list (lib/activities/sport.ts). Kept under this name for its many readers. */
export const PR_RUN_TYPES: string[] = [...RUN_TYPES];

export interface RunActivityRow {
  id?: string;
  activity_name?: string | null;
  activity_type?: string | null;
  start_time: string;
  distance: number;
  duration: number;
  /** Optional, and only read by the seven-day report's extra metrics. */
  elevation_gain?: number | null;
  calories?: number | null;
  /**
   * The activity's laps, when the caller selected them. OPTIONAL on purpose:
   * supplying them upgrades the bucket search from "was this whole run a 5K?" to
   * "was there a 5K inside this run?" (see best-segment.ts), and every caller
   * that doesn't need that keeps a cheap query. The result is only ever more
   * accurate, never less, so the two kinds of caller cannot disagree about
   * whether a PR is real — only about whether they can see it.
   */
  laps?: LapLike[] | null;
}

/** Runs that count toward a PR bucket: real distance/duration, run-type only. */
/**
 * A run for every km total, board, streak and recap (night queue #82): the PR list's run types, and a row
 * with no type at all (older Strava rows) — the same rule filterQualifyingRuns applies. Kept in JS rather
 * than as `.in('activity_type', …)` because that would drop the untyped rows.
 */
export function isRunActivityType(type: string | null | undefined): boolean {
  return isRunType(type);
}

export function filterQualifyingRuns<T extends RunActivityRow>(acts: T[]): T[] {
  return acts.filter(
    (a) => a.distance > 0 && a.duration > 0 && isRunType(a.activity_type),
  );
}

export interface DistanceBest {
  key: string;
  label: string;
  meters: number;
  seconds: number | null;
  date: string | null;
  activityName: string | null;
  /** Present only when the source rows included `id` (award-engine needs this; the display route doesn't). */
  activityId: string | null;
  /**
   * The best was a continuous stretch measured INSIDE a longer run, rather than
   * the whole run scaled to the bucket distance. Worth surfacing: "5K in 20:06"
   * taken out of a 21 km run is a fact about a run the reader may not recognise
   * from its name, and the first question is always "which run?".
   */
  fromSegment: boolean;
  /** How long the run it came out of was, in metres — context for `fromSegment`. */
  sourceMeters: number | null;
}

/**
 * Fastest qualifying effort per bucket.
 *
 * Two ways a run can supply one, best of both:
 *
 *  1. A continuous segment inside it, when the row carries `laps`. Exact
 *     distance, no scaling. See best-segment.ts for why this had to exist.
 *  2. The whole run, scaled to the bucket distance, when it lands in the
 *     tolerance window. Kept as the fallback because most rows have no laps
 *     stored yet (the laps backfill drains on a cron), and it is the only way a
 *     4.95 km run can register as a 5K at all. The window is ASYMMETRIC — see
 *     `PrBucket.under` for why scaling a short run up is a different claim from
 *     scaling a long one down.
 *
 * (1) beats (2) on the same run whenever both exist, because scaling a whole run
 * charges the target distance at the run's AVERAGE pace — on a long run that is
 * a warm-up and a cool-down averaged into a race effort.
 */
/**
 * Runs whose distance the watch did not measure over ground. A treadmill run's
 * kilometres are the wrist accelerometer's guess, and a virtual run's are the app's:
 * fine for "how much did I run this month", not for "my 5K". Measured 2026-10-16:
 * a treadmill run with "1 km" laps of 2:17 at heart rate 134 held the club's 10K
 * record (29:53) and its second 5K (14:46). They still count for volume and for
 * the longest run — only the time-for-distance bests leave them out.
 */
export const UNMEASURED_RUN_TYPES: string[] = [...SHARED_UNMEASURED];

/**
 * Faster than 2:45/km is not a run, whatever the row says: 13:45 for 5K, under the
 * club's best by over a minute and a 2:00 marathon pace. A Garmin row of "5,000 m
 * in 27 s" held the club's 5K record on 2026-10-16. Such an effort is skipped, and
 * the next-best real one stands. Defined with the lap check in best-segment.ts.
 */
export { FASTEST_PLAUSIBLE_PACE_SEC_PER_KM };

/** The runs whose distance the watch measured over ground (see UNMEASURED_RUN_TYPES). */
export function measuredRuns<T extends RunActivityRow>(runs: T[]): T[] {
  return runs.filter(r => !isUnmeasuredRunType(r.activity_type));
}

/**
 * What ONE run is worth in one bucket: its fastest continuous stretch of the
 * distance when the laps hold one, else the whole run scaled when it lands in the
 * window, else null. Faster than a person can run is null as well.
 *
 * The only place this arithmetic lives. `computeDistanceBests` takes the minimum
 * of it, and the record history (record-history.ts) walks it run by run in date
 * order — so the last time the history says the record fell is, by construction,
 * the record the card shows.
 */
export function bucketEffort(
  r: RunActivityRow,
  b: PrBucket,
): { seconds: number; fromSegment: boolean } | null {
  const floor = (b.meters / 1000) * FASTEST_PLAUSIBLE_PACE_SEC_PER_KM;
  // A segment faster than a person can run is a GPS jump inside the run, not the
  // run's best: fall back to the whole run rather than lose the run.
  const found = r.distance >= b.meters ? bestSegmentSeconds(r.laps, b.meters) : null;
  const segment = found !== null && found >= floor ? found : null;
  if (segment !== null) return { seconds: segment, fromSegment: true };

  const lo = b.meters * (1 - b.under);
  const hi = b.meters * (1 + b.over);
  if (r.distance < lo || r.distance > hi) return null;
  // Normalize to the exact bucket distance so a 5.2km run's "5K time" is
  // comparable (scale duration by the bucket/actual distance ratio).
  const seconds = Math.round(r.duration * (b.meters / r.distance));
  if (seconds < floor) return null;
  return { seconds, fromSegment: false };
}

/** Wall-clock order of two start_time strings (Convention A); unparseable sorts last. */
export function startMs(startTime: string | null | undefined): number {
  if (!startTime) return Number.POSITIVE_INFINITY;
  const s = startTime.trim().replace(' ', 'T');
  const ms = Date.parse(/(Z|[+-]\d{2}:?\d{2})$/.test(s) ? s : `${s}Z`);
  return Number.isNaN(ms) ? Number.POSITIVE_INFINITY : ms;
}

/** The tie rule for equal times: earlier start, then the smaller id. Order-independent. */
function runsBefore(r: RunActivityRow, best: { date: string; id: string | null }): boolean {
  const a = startMs(r.start_time), b = startMs(best.date);
  if (a !== b) return a < b;
  return (r.id ?? '\uffff') < (best.id ?? '\uffff');
}

export function computeDistanceBests<T extends RunActivityRow>(
  runs: T[],
  /**
   * Runs the athlete took out of their records (migration 146), per bucket or all.
   * Every caller that shows a record passes them, so the run leaves the profile, the
   * board, the record screen and the badge together. The run stays in `runs` for
   * everything else the caller does with it.
   */
  opts: { excluded?: PrExclusions } = {},
): DistanceBest[] {
  const measured = measuredRuns(runs);
  return PR_BUCKETS.map((b) => {
    let best:
      | { seconds: number; date: string; name: string | null; id: string | null; fromSegment: boolean; sourceMeters: number }
      | null = null;

    for (const r of measured) {
      if (isExcluded(opts.excluded, r.id, b.key)) continue;
      const effort = bucketEffort(r, b);
      if (!effort) continue;

      // A tie goes to the EARLIER run (then the smaller id), whatever order the rows came in.
      // It used to be "first row wins", so the answer followed each caller's query order:
      // /api/athletes/prs reads newest-first and the club snapshot reads by id, and two equal
      // times put one run on the profile and another in the club table (d0112 item 7). Earlier
      // is also what the record history says: an equal time never broke the record
      // (record-history.ts walks by date, strictly faster only).
      if (!best || effort.seconds < best.seconds || (effort.seconds === best.seconds && runsBefore(r, best))) {
        best = {
          seconds: effort.seconds,
          date: r.start_time,
          name: r.activity_name ?? null,
          id: r.id ?? null,
          fromSegment: effort.fromSegment,
          sourceMeters: r.distance,
        };
      }
    }

    return {
      key: b.key,
      label: b.label,
      meters: b.meters,
      seconds: best?.seconds ?? null,
      date: best?.date ?? null,
      activityName: best?.name ?? null,
      activityId: best?.id ?? null,
      fromSegment: best?.fromSegment ?? false,
      sourceMeters: best?.sourceMeters ?? null,
    };
  });
}
