/**
 * S5 (14.12, owner rule "no maps for anyone in U21"; flag `youth_no_gps_store`, club scope, default off): the activity
 * syncs store no GPS for a U21 youth's run — no start/end point, place, trace (`gps_points`), polyline flag or GPX file.
 * The run itself (distance, time, pace, HR, laps) is stored as before.
 *
 * Write-time only: the GPS keys are LEFT OUT of the write, never set to null, so turning this on deletes nothing that is
 * already stored (deleting stored data is a separate owner decision). Fails closed: a failed youth read stores no GPS
 * for that write; the existing route-repair paths (Strava summary-polyline recovery, Garmin `?mode=route`) refill an
 * adult's map on a later sync. A flag read that cannot answer counts as on (lib/youth/flag-guard.ts).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { youthAthleteIds } from './world';
import { youthGuardOn } from './flag-guard';

/** The `athlete_activities` columns that carry a place or a route. */
export const STORED_GPS_COLUMNS = [
  'start_lat', 'start_lng', 'end_lat', 'end_lng', 'location_name', 'gps_points', 'has_polyline', 'strava_gpx_url',
  'route_preview', 'route_preview_hd',
] as const;

/** One flag read + one (cached) youth read for a whole sync batch → a per-athlete answer. */
export async function youthGpsStoreGuard(db: SupabaseClient): Promise<(athleteId: string | null | undefined) => boolean> {
  if (!(await youthGuardOn(db, 'youth_no_gps_store'))) return () => false;
  const youth = await youthAthleteIds(db);
  return (athleteId) => youth.failed || (!!athleteId && youth.ids.has(athleteId));
}

/** The same answer for one athlete. */
export async function youthGpsStoreWithheld(db: SupabaseClient, athleteId: string | null | undefined): Promise<boolean> {
  return (await youthGpsStoreGuard(db))(athleteId);
}

/** The write without its GPS columns (left out, not nulled). */
export function omitStoredGps<T extends Record<string, unknown>>(row: T): T {
  const out: Record<string, unknown> = { ...row };
  for (const k of STORED_GPS_COLUMNS) delete out[k];
  return out as T;
}
