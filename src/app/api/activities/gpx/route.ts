import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { gpsWithheld, isYouthNow, youthAthleteIds } from '@/lib/youth/world';
import { GPX_BUCKET, gpxPathOf } from '@/lib/strava/gpx-store';
import { featureKnown } from '@/lib/features/server';
import { fileLine, realPoints, routeGpx } from '@/lib/activities/route-gpx';
import { loadPictureAreas } from '@/lib/privacy/hidden-areas';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/activities/gpx?activityId=<uuid> — the run's GPX, for its owner.
 *
 * The file is in a private bucket (lib/strava/gpx-store). This answers with a link to it
 * that lasts a minute, and only for the runner whose run it is, or the super user (support).
 * Strava's terms show a member's data to that member — so not to their coach or pack.
 * That minute is for the tap that asked: nothing keeps the link, and every download asks here again. A link opened later is
 * refused by the storage itself with an error, never with a file. A session that ended: 401 { code: 'session_invalid' }.
 * 404 { code: 'not_found' }: no such run of theirs; 404 { code: 'no_gpx' }: the run has no file;
 * 503 { code: 'gpx_unread' }: it could not be checked now, and is worth another try.
 * `Accept: application/json` gets `{ url }` instead of the redirect: a page's own link can't carry the session.
 *
 * `&built=1` (the app's own-run row, `native_run_file`, off) answers a file itself, `{ gpx }`, always made here from the points the run
 * already has, without its first and last 200 m, without the runner's hidden
 * areas and without hours. It needs `route_area_cut` too: with the areas off or not read there is no file (503). The stored file, which has the whole route and exact times, is not
 * handed over this way. Only for the runner whose run it is, never for support. Switch off, or no `built`: the route is as it was.
 * A switch that was not read is 503, not "off".
 */
const unread = (what: string, error: unknown) => {
  console.error(`[activities/gpx] ${what} not read`, errorCode(error));
  return NextResponse.json({ error: 'GPX could not be read', code: 'gpx_unread' }, { status: 503 });
};
const noGpx = () => NextResponse.json({ error: 'No GPX', code: 'no_gpx' }, { status: 404 });
/** Only the file itself: the storage gives the same 404 for a bucket it does not find, and that is not "the run has no file". */
const isMissing = (e: { message?: string }) => /\bobject not found\b/i.test(e.message ?? '');

const youthNoFile = () => NextResponse.json({ error: 'No GPX', code: 'youth_no_location' }, { status: 404 });

/** The file made from the run's own points, or null: not asked for, or the switch is off. Every failure has its code. */
async function madeFile(supabase: ReturnType<typeof createServerClient>, activityId: string, athleteId: string): Promise<NextResponse | null> {
  try {
    const on = await featureKnown('native_run_file', athleteId);
    if (on === null) return unread('switch', null);
    if (!on) return null;
    // Read now, not from the cached list: this hands over a route.
    if (await isYouthNow(supabase, athleteId)) return youthNoFile();
    const { data, error } = await supabase.from('athlete_activities').select('athlete_id, gps_points, activity_name').eq('id', activityId).maybeSingle();
    if (error) return unread('points', error);
    if (!data || data.athlete_id !== athleteId) return noGpx();
    const line = fileLine(data.gps_points);
    if (!line) return noGpx();
    // The runner may pass it on, so by the shared pictures' rule: their own areas, read now. Not read, or `route_area_cut` off: no file.
    const areas = (await loadPictureAreas(supabase, [{ id: activityId, athleteId, points: realPoints(data.gps_points) }]))?.of(activityId);
    if (!Array.isArray(areas)) return unread('hidden areas', null);
    const gpx = routeGpx(line, areas, { name: data.activity_name });
    return gpx ? NextResponse.json({ gpx }, { headers: { 'Cache-Control': 'private, no-store' } }) : noGpx();
  } catch (error) {
    return unread('made file', error);
  }
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const activityId = searchParams.get('activityId');
  if (!activityId || !/^[0-9a-f-]{36}$/i.test(activityId)) return NextResponse.json({ error: 'activityId (uuid) required', code: 'bad_request' }, { status: 400 });
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (caller.viewingAsBy) return NextResponse.json({ error: 'read-only while viewing as', code: 'view_as_read_only' }, { status: 403 });
  const supabase = createServerClient();
  const { data: row, error: rowError } = await supabase.from('athlete_activities').select('athlete_id, strava_gpx_url').eq('id', activityId).maybeSingle();
  if (rowError) return unread('run', rowError);
  if (!row || (row.athlete_id !== caller.athleteId && !caller.isSuperUser)) return NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });
  if (searchParams.get('built') === '1' && caller.athleteId && row.athlete_id === caller.athleteId) {
    const made = await madeFile(supabase, activityId, caller.athleteId);
    if (made) return made;
  }
  // Y5: a U21 youth's GPX (the whole route) goes to nobody, the youth included (owner: no map for anyone).
  if (gpsWithheld(await youthAthleteIds(supabase), caller, row.athlete_id)) return youthNoFile();
  const path = gpxPathOf(row.strava_gpx_url);
  if (!path) return noGpx();
  const { data, error } = await supabase.storage.from(GPX_BUCKET).createSignedUrl(path, 60, { download: 'activity.gpx' });
  if (error && isMissing(error)) return noGpx();
  if (error || !data?.signedUrl) return unread('file', error);
  if (request.headers.get('accept')?.includes('application/json')) return NextResponse.json({ url: data.signedUrl }, { headers: { 'Cache-Control': 'private, no-store' } });
  return NextResponse.redirect(data.signedUrl, { headers: { 'Cache-Control': 'private, no-store' } });
}
