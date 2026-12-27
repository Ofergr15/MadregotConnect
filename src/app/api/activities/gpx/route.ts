import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { gpsWithheld, youthAthleteIds } from '@/lib/youth/world';
import { GPX_BUCKET, gpxPathOf } from '@/lib/strava/gpx-store';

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
 */
const unread = (what: string, error: unknown) => {
  console.error(`[activities/gpx] ${what} not read`, (error as { message?: string } | null)?.message ?? '');
  return NextResponse.json({ error: 'GPX could not be read', code: 'gpx_unread' }, { status: 503 });
};
const noGpx = () => NextResponse.json({ error: 'No GPX', code: 'no_gpx' }, { status: 404 });
/** Only the file itself: the storage gives the same 404 for a bucket it does not find, and that is not "the run has no file". */
const isMissing = (e: { message?: string }) => /\bobject not found\b/i.test(e.message ?? '');

export async function GET(request: Request) {
  const activityId = new URL(request.url).searchParams.get('activityId');
  if (!activityId || !/^[0-9a-f-]{36}$/i.test(activityId)) return NextResponse.json({ error: 'activityId (uuid) required' }, { status: 400 });
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (caller.viewingAsBy) return NextResponse.json({ error: 'read-only while viewing as', code: 'view_as_read_only' }, { status: 403 });
  const supabase = createServerClient();
  const { data: row, error: rowError } = await supabase.from('athlete_activities').select('athlete_id, strava_gpx_url').eq('id', activityId).maybeSingle();
  if (rowError) return unread('run', rowError);
  if (!row || (row.athlete_id !== caller.athleteId && !caller.isSuperUser)) return NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });
  // Y5: a U21 youth's GPX (the whole route) goes to nobody, the youth included (owner: no map for anyone).
  if (gpsWithheld(await youthAthleteIds(supabase), caller, row.athlete_id)) return NextResponse.json({ error: 'No GPX', code: 'youth_no_location' }, { status: 404 });
  const path = gpxPathOf(row.strava_gpx_url);
  if (!path) return noGpx();
  const { data, error } = await supabase.storage.from(GPX_BUCKET).createSignedUrl(path, 60, { download: 'activity.gpx' });
  if (error && isMissing(error)) return noGpx();
  if (error || !data?.signedUrl) return unread('file', error);
  if (request.headers.get('accept')?.includes('application/json')) return NextResponse.json({ url: data.signedUrl }, { headers: { 'Cache-Control': 'private, no-store' } });
  return NextResponse.redirect(data.signedUrl, { headers: { 'Cache-Control': 'private, no-store' } });
}
