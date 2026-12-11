/**
 * IS A HAND-ENTERED TIME BELIEVABLE? — the one rule (d0112 item 4).
 *
 * A time a person typed (a stated PR in athlete_pr_overrides, a coach-entered 2000 m benchmark)
 * is refused or left out when it is FASTER THAN THE WORLD RECORD for its distance, or SLOWER than
 * a walked effort (1.1 m/s — a marathon in 10:39:15). Exactly the world record is allowed.
 *
 * Used by every place that shows or takes a stated time, so they cannot disagree:
 *   • the entry form / PUT /api/athletes/prs   — prSecondsProblem (lib/prs/overrides.ts)
 *   • the profile records + the club table     — recordBests drops an implausible stated time,
 *                                                so the derived best shows (lib/prs/record-bests.ts),
 *                                                and GET /api/club/records filters a stored snapshot
 *   • the podium                               — lib/records/podium.ts (counted in `excluded`)
 *   • the 2000 m benchmark table               — benchmarkBests (lib/records/server.ts)
 *
 * SYNCED runs keep their own rules (pr-buckets: FASTEST_PLAUSIBLE_PACE_SEC_PER_KM on the run and
 * its laps); `isPlausibleRecord` passes every `source: 'auto'` entry through untouched.
 *
 * Before this module the form and the podium used a speed cap (6.5 m/s = 2:34/km) — a 1:48
 * marathon passed, while a 12:51 5K (the road WR ballpark) was refused. Now the floor is the record.
 *
 * WORLD_RECORD_SEC: the fastest ratified mark (men, track or road, whichever is faster), whole
 * seconds rounded DOWN, as of mid-2026. If a record falls, lower the number. A floor a little
 * low only lets a typo through; it never refuses a real result.
 *   2000 m   4:44.79  El Guerrouj (1999)              → 284
 *   5000 m  12:35.36  Cheptegei (track, 2020)         → 755
 *   10000 m 26:11.00  Cheptegei (track, 2020)         → 1571
 *   21097 m   56:42   Kiplimo (Barcelona, 2025)       → 3402
 *   42195 m 1:59:30   kept below Kiptum's 2:00:35 (2023) to cover the 2026 sub-2 run → 7170
 */

export const WORLD_RECORD_SEC: Readonly<Record<number, number>> = Object.freeze({
  2000: 284,
  5000: 755,
  10000: 1571,
  21097: 3402,
  42195: 7170,
});

/** Slower than this (m/s) is not a run nor a race walk worth a record: 10:39:15 for a marathon. */
export const SLOWEST_PLAUSIBLE_SPEED_MPS = 1.1;

export type TimeProblem = 'unknown-distance' | 'too-fast' | 'too-slow';

/** [min, max] whole seconds for a distance with a known record, else null. */
export function plausibleTimeBounds(meters: number | null | undefined): { min: number; max: number } | null {
  if (meters == null || !Number.isFinite(meters)) return null;
  const wr = WORLD_RECORD_SEC[meters];
  if (wr == null) return null;
  return { min: wr, max: Math.floor(meters / SLOWEST_PLAUSIBLE_SPEED_MPS) };
}

/**
 * null = believable. A missing / unknown distance is a problem (nothing to compare with), and so
 * is a non-finite or non-positive time.
 */
export function handEnteredTimeProblem(meters: number | null | undefined, seconds: number): TimeProblem | null {
  const b = plausibleTimeBounds(meters);
  if (!b) return 'unknown-distance';
  if (!Number.isFinite(seconds) || seconds <= 0) return 'too-fast';
  if (seconds < b.min) return 'too-fast';
  if (seconds > b.max) return 'too-slow';
  return null;
}

/** A record row as shown: synced ('auto', or no source) always passes; a manual one must be believable. */
export function isPlausibleRecord(entry: { seconds: number; source?: 'auto' | 'manual' | string | null }, meters: number | null | undefined): boolean {
  if (entry.source !== 'manual') return true;
  return handEnteredTimeProblem(meters, entry.seconds) == null;
}
