import { GPX_BUCKETS, YOUTH_GPS_ACTIVITY_COLUMNS } from '@/lib/youth/gps-purge';
import { chunks, type Eraser, type Row } from './steps';

/** What a run is called once it has no name of its own: Garmin's own name is the town, and a member's own can be anything. */
export const NAMELESS_RUN = 'ריצה';

/**
 * Everything on a run that says where it was, or that somebody wrote. The numbers stay. `strava_streams` holds only how many samples there were
 * (lib/strava/enrich), and goes too: it is the description of a trace that is gone.
 */
export const PLACE_OF_RUN: Row = {
  ...Object.fromEntries(YOUTH_GPS_ACTIVITY_COLUMNS.map((c) => [c, c === 'has_polyline' ? false : null])),
  strava_streams: null, activity_name: NAMELESS_RUN,
  // Garmin's laps hold the place each one started. The other two are the record along a strength session.
  laps: null, splits: null, strength_hr: null, exercise_sets: null,
};

/** 1. Where they ran: the runs, their GPX files (and the old public copies), the live race positions and the live-track link. */
export async function erasePlaces(e: Eraser): Promise<void> {
  const all = Object.keys(PLACE_OF_RUN);
  const has = await Promise.all(all.map((c) => e.has('athlete_activities', c)));
  const columns = all.filter((_, i) => has[i]);
  // Not known which columns there are: it is in `failed`, and nothing is written half.
  if (columns.length && !has.includes(null)) {
    // Only runs that still hold something: this runs twice in a deletion, and again on every try.
    const holds = columns.map((c) => (c === 'has_polyline' ? `${c}.eq.true` : c === 'activity_name' ? `${c}.neq.${NAMELESS_RUN}` : `${c}.not.is.null`)).join(',');
    const runs = await e.rows('athlete_activities', 'athlete_id', 'id', 'id', holds);
    const patch = Object.fromEntries(columns.map((c) => [c, PLACE_OF_RUN[c]]));
    // In parts: some have thousands of runs, and each holds a whole route. Each part again by the person.
    for (const part of chunks((runs ?? []).map((r) => r.id))) {
      if (!(await e.run('athlete_activities', () => e.db.from('athlete_activities').update(patch).in('id', part).eq('athlete_id', e.id)))) break;
    }
  }
  // `<athlete id>/<strava id>.gpx` (lib/strava/gpx-store). Only their own folder: a path kept on a row is never followed.
  for (const bucket of GPX_BUCKETS) await e.empty(bucket, e.id);
  await e.drop('race_positions');
  await e.blank('race_entries', 'athlete_id', { livetrack_url: null, livetrack_state: null, goal_sec: null });
}
