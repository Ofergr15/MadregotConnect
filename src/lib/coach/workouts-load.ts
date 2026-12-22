/**
 * The load (עומס) column of the staff workouts table: the STORED load of each run, the number the week board and
 * GET /api/academy/activity-load print, never a second calculation.
 *
 *  - read only: a run nobody has priced yet has no load here until the trainee's or coach's own screen, or the nightly
 *    sweep (lib/academy/load-server), prices and stores it;
 *  - a row those screens would price again (older formula, another or a corrected test, laps that arrived later —
 *    `isStale`) is left out too, so the table never shows a number they no longer show;
 *  - before migration 142, or on a failed read, nobody has a load.
 */

import type { createServerClient } from '@/lib/supabase/server';
import { expectedBasis, isStale, lapsArrived, loadTestsFor, ACTIVITY_LOADS_TABLE } from '@/lib/academy/load-server';

type Db = ReturnType<typeof createServerClient>;

export interface LoadRun { id: string; athlete_id: string; start_time: string; activity_type: string | null }
interface StoredRow {
  activity_id: string; load: number | null; source: string | null;
  basis_test_date: string | null; formula_version: number | null; threshold_sec: number | string | null;
}

/** Activity id → its current stored load, rounded as on the week board. Absent = none to show. */
export async function storedRunLoads(db: Db, runs: LoadRun[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!runs.length) return out;
  const [stored, tests] = await Promise.all([
    db.from(ACTIVITY_LOADS_TABLE)
      .select('activity_id, load, source, basis_test_date, formula_version, threshold_sec')
      .in('activity_id', runs.map((r) => r.id)),
    loadTestsFor(db, [...new Set(runs.map((r) => r.athlete_id))]),
  ]);
  if (stored.error) return out;
  const byId = new Map(((stored.data || []) as StoredRow[]).map((r) => [r.activity_id, r]));
  const averaged = runs.filter((r) => byId.get(r.id)?.source === 'pace_avg').map((r) => r.id);
  const withLaps = averaged.length ? await lapsArrived(db, averaged) : new Set<string>();
  for (const r of runs) {
    const row = byId.get(r.id);
    if (!row || row.load == null) continue;
    if (isStale(row, expectedBasis(r, tests[r.athlete_id] || []), false, withLaps.has(r.id))) continue;
    out.set(r.id, Math.round(Number(row.load)));
  }
  return out;
}
