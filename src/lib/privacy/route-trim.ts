/**
 * START/FINISH PRIVACY ZONE — every route shown to anyone other than the runner
 * and staff loses its first and last 200 m (Ofer, 2026-11-21, settings rev 3 Q2).
 *
 * Done on the server, in the projection and the detail routes, so the full trace
 * never reaches another member's device: the start and end of a run are usually
 * someone's front door. Distances are along the track (haversine), not from the
 * endpoints, so a loop that finishes where it started loses both ends properly.
 *
 * A route of 400 m or less trims to nothing (null) — there is no middle to show.
 */
import { gpsWithheld, type YouthRead } from '@/lib/youth/world';
import { cutHiddenAreas, longestPiece, type HiddenHere } from './area-cut';
import { isPlace, trimRouteEnds, type LatLng } from './route-ends';

export { ROUTE_TRIM_M, haversineM, isPlace, trimRouteEnds, type LatLng } from './route-ends';

/** Whether this viewer sees the whole trace: the runner themselves, or staff. */
export function seesFullRoute(
  viewer: { athleteId: string | null; isStaff: boolean; isSuperUser?: boolean },
  ownerAthleteId: string | null | undefined,
): boolean {
  if (viewer.isStaff || viewer.isSuperUser) return true;
  return !!ownerAthleteId && viewer.athleteId === ownerAthleteId;
}

/**
 * The route as this viewer may see it. With `youth` (lib/youth/world.ts, migration 414): no route
 * at all for a youth's run, to anyone, and none for a youth viewer. `hidden` (hidden-areas.ts) is
 * this run's areas; required, so that no caller forgets it.
 */
export function routeForViewer<P extends LatLng>(
  points: P[] | null | undefined,
  viewer: { athleteId: string | null; isStaff: boolean; isSuperUser?: boolean },
  ownerAthleteId: string | null | undefined,
  youth: YouthRead | undefined,
  hidden: HiddenHere,
): P[] | null {
  if (!Array.isArray(points)) return null;
  if (youth && gpsWithheld(youth, viewer, ownerAthleteId)) return null;
  return seesFullRoute(viewer, ownerAthleteId) ? points : routeForOthers(points, hidden);
}

/** The line another member gets: without its two ends, and without the hidden areas when there are any. */
export function routeForOthers<P extends LatLng>(points: P[] | null | undefined, hidden: HiddenHere): P[] | null {
  if (hidden === null || !Array.isArray(points)) return null;
  const trimmed = trimRouteEnds(points.filter(isPlace));
  if (!trimmed || hidden === 'off') return trimmed;
  return longestPiece(cutHiddenAreas(trimmed, hidden));
}
