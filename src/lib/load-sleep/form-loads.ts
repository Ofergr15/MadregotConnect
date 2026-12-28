import { isRunType } from '@/lib/activities/sport';
import { activityLoad, maxHrOf, thresholdOn, type LoadActivity, type TestPoint } from '@/lib/academy/load';
import { rhrOn } from '@/lib/academy/load-server';
import { twinIds } from '@/lib/academy/twins';
import { activityLocalDateStr } from '@/lib/utils';
import type { FormRow } from './form';
import { stravaOnly } from './server';

/**
 * The loads behind a runner's own form, made only of what did not come from Strava (question 20: Strava's API Policy 5.4 rules out
 * "analytics, analyses" of its data and combining it with other data, and covers what is derived from it). The formula is the
 * academy's (lib/academy/load.ts); the stored loads are not used, because a stored load of a Garmin run can stand on Strava:
 *   - the highest heart rate is taken over all the runs, Strava's too;
 *   - a run that Strava brought first and Garmin took over (`upgradePatch`) keeps what Garmin did not send, and a load made before it;
 *   - a test can be a Strava run.
 */

export interface OwnRunRow extends LoadActivity {
  id: string;
  source: string | null;
  garmin_activity_id: number | string | null;
  strava_activity_id: number | string | null;
}
/** `strava`: the test was taken from a run that Strava brought. */
export interface OwnTest extends TestPoint { strava: boolean }

/** Only the Strava sync writes this id, and a run that Garmin took over keeps it. */
export const touchedByStrava = (r: Pick<OwnRunRow, 'source' | 'garmin_activity_id' | 'strava_activity_id'>) => stravaOnly(r) || r.strava_activity_id != null;

/** Laps are stored as they came, and only Strava's have these keys. */
const stravaLaps = (laps: unknown) => Array.isArray(laps)
  && laps.some((l) => !!l && typeof l === 'object' && ('moving_time' in l || 'elapsed_time' in l || 'lap_index' in l));

/** A run of both: its time, distance and laps are Garmin's. A heart rate or a moving time may be Strava's, and the row does not say. */
const garminPart = (r: OwnRunRow): OwnRunRow => (r.strava_activity_id == null ? r
  : { ...r, average_hr: null, max_hr: null, moving_duration: null, laps: stravaLaps(r.laps) ? null : r.laps });

/** `leftOut`: runs with no load because what they need came from Strava. */
export function ownFormRows(input: {
  runs: OwnRunRow[]; tests: OwnTest[]; nights: Array<{ date: string; resting_hr: number | null }>; today: string;
}): { rows: FormRow[]; leftOut: Set<string> } {
  const { tests, nights, today } = input;
  // The copies first: a run that both have as two rows is Garmin's.
  const copies = twinIds(input.runs);
  const leftOut = new Set<string>();
  const own = input.runs.filter((r) => !stravaOnly(r)).map(garminPart);
  const maxHr = maxHrOf(own.map((r) => ({ date: activityLocalDateStr(r.start_time), maxHr: r.max_hr, type: r.activity_type })), today);
  const rows = input.runs.map((run): FormRow => {
    const base = { activityId: String(run.id), date: activityLocalDateStr(run.start_time), sec: Number(run.duration) || 0 };
    if (copies.has(run.id) || !isRunType(run.activity_type)) return { ...base, load: null, source: 'not_run' };
    // Not an older test in its place: that one was replaced, and would price the run wrongly.
    const test = thresholdOn(base.date, tests) as OwnTest | null;
    const priced = stravaOnly(run) ? null
      : activityLoad(garminPart(run), { tests: test && !test.strava ? [test] : [], rhr: rhrOn(nights, base.date), maxHr });
    if (priced?.load != null) return { ...base, load: priced.load, source: priced.source };
    if (touchedByStrava(run) || test?.strava) leftOut.add(base.activityId);
    return { ...base, load: null, source: 'none' };
  });
  return { rows, leftOut };
}
