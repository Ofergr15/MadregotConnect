import type { SupabaseClient } from '@supabase/supabase-js';
import { loadPictureAreas, type AreaRun } from '@/lib/privacy/hidden-areas';
import { routeForOthers, type LatLng } from '@/lib/privacy/route-trim';
import { realPoints } from '@/lib/share/mask';

/** The run of the year as its story may be shared, for whoever is watching. The slide stays when no line is left. */
export async function pictureMoment<M extends { activityId: string; route: LatLng[] }>(
  db: SupabaseClient, athleteId: string, moment: M,
): Promise<M & { routeCut?: true }> {
  const line = await loadPictureLine(db, [{ id: moment.activityId, athleteId }]);
  return line ? { ...moment, route: line(moment.activityId, moment.route) ?? [], routeCut: true } : moment;
}

/** The line of one run as a shared picture may draw it; null = none. */
export type PictureLine = <P extends LatLng>(runId: string, points: P[] | null | undefined) => P[] | null;

/**
 * THE ONE CUT for a line on a shared picture (switch `route_area_cut`): the maps' own helper, without the ends and without
 * the areas of the runner whose run it is, whoever makes the picture. null = the switch is off, and the picture is made as
 * before (sharePictureRoute, lib/share/mask.ts). The browser and the app draw the picture, so the server sends them the line
 * already cut, marked `routeCut`; the areas themselves are never sent.
 */
export async function loadPictureLine(db: SupabaseClient, runs: AreaRun[]): Promise<PictureLine | null> {
  const areas = await loadPictureAreas(db, runs);
  return areas && ((runId, points) => routeForOthers(realPoints(points), areas.of(runId)));
}
