import type { SupabaseClient } from '@supabase/supabase-js';
import { workoutTitleOf } from '@/lib/run-analysis/workout';
import { looksLikeAuthFailure } from '@/lib/providers/health';
import { isMissingColumn, withoutColumns } from '@/lib/supabase/schema-drift';
import { omitStoredGps, youthGpsStoreGuard } from '@/lib/youth/no-gps-store';
import { mapActivityDetail } from './activity-detail';
import { shouldAttemptGarmin } from './auth-backoff';
import { errorStatus, garminBrakeRemaining, reportGarminAuthFailure } from './auth-guard';
import { GarminClient } from './client';
import { narrowExecutedWorkout } from './executed-workout';
import { lapsWorthStoring, narrowLaps } from './laps';
import { persistRefreshedGarminTokensForAll } from '@/lib/garmin/persist-tokens';
import { saveActivityStream } from './stream-store';
import { parseActivityStream, polylineFromDetails } from './streams';

/**
 * Complete the runs a sync stored from the activity list alone, because Garmin answered a
 * per-run call with a 429 (api/garmin/sync-activities). No sync comes back to a run it already
 * has, so without this a first sync that met one 429 left up to 99 runs with no map and no laps.
 *
 * WHICH RUNS. `has_polyline` NULL, "not read yet": the sync writes it on exactly those runs.
 * Every other row says true or false (the column defaults to false), the thousands of old runs
 * the history import stored without a map included, so this never turns into a sweep of the
 * club's whole past.
 *
 * LIMITS. RUNS_PER_TICK runs a tick, newest first across the club, at most four Garmin calls
 * each. A run is done after one real answer: a treadmill run is stored as "no route". Garmin
 * not knowing the run (404) is an answer too. A 429 stops the pass and leaves the run waiting.
 * Any other failure is tried again until the row is GIVE_UP_MS old; then it is let go with
 * `gps_points` NULL, where the staff repair (?mode=route) still finds it.
 */
export const RUNS_PER_TICK = 5;
export const GIVE_UP_MS = 48 * 3_600_000;
/** Rows looked at to find those runs; more than one member's full first sync. */
const LOOK_AT = 300;

const OPTIONAL_COLUMNS = ['workout_title', 'executed_workout', 'garmin_workout_id', 'laps'];

interface UnreadRun {
  id: string;
  athlete_id: string;
  garmin_activity_id: number;
  distance: number | null;
  created_at: string | null;
}

export interface UnreadRunsResult {
  completed: number;
  /** Let go: Garmin does not know the run, or it kept failing. */
  gaveUp: number;
  /** Failed this time and will be asked again. */
  failed: number;
  rateLimited?: true;
}

/** One tick's budget. Null when there is nothing to do, or while Garmin's 429 brake is on. */
export async function completeUnreadRuns(
  supabase: SupabaseClient,
  hasTime: () => boolean = () => true,
): Promise<UnreadRunsResult | null> {
  if (garminBrakeRemaining() > 0) return null;
  const { data, error } = await supabase
    .from('athlete_activities')
    .select('id, athlete_id, garmin_activity_id, distance, created_at')
    .is('has_polyline', null)
    // A Strava row holds its negated id here; Garmin has never heard of it.
    .gt('garmin_activity_id', 0)
    .order('start_time', { ascending: false })
    .limit(LOOK_AT);
  if (error) throw error;
  const waiting = (data || []) as UnreadRun[];
  if (waiting.length === 0) return null;

  const { data: athletes, error: athletesError } = await supabase
    .from('athletes')
    .select('id, garmin_auth, garmin_auth_failed_at, garmin_last_sync_at')
    .in('id', [...new Set(waiting.map((r) => r.athlete_id))])
    .not('garmin_auth', 'is', null)
    .neq('status', 'removed');
  if (athletesError) throw athletesError;
  // A member who disconnected, or whose credential is refused, must not hold the others' places.
  const authById = new Map((athletes || []).filter((a) => shouldAttemptGarmin(a, Date.now())).map((a) => [a.id, a.garmin_auth]));
  const runs = waiting.filter((r) => authById.has(r.athlete_id));
  if (runs.length === 0) return null;

  const noYouthGps = await youthGpsStoreGuard(supabase);
  const clients = new Map<string, GarminClient>();
  const refused = new Set<string>();
  const result: UnreadRunsResult = { completed: 0, gaveUp: 0, failed: 0 };
  let tried = 0;

  for (const run of runs) {
    if (tried >= RUNS_PER_TICK || !hasTime()) break;
    if (refused.has(run.athlete_id)) continue;
    tried++;
    let client = clients.get(run.athlete_id);
    try {
      if (!client) {
        client = new GarminClient(authById.get(run.athlete_id) as never, run.athlete_id);
        clients.set(run.athlete_id, client);
      }
      await completeRun(supabase, client, run, noYouthGps(run.athlete_id));
      result.completed++;
    } catch (e) {
      if (client?.rateLimited) {
        reportGarminAuthFailure('sync_detail', 429, 'activity');
        result.rateLimited = true;
        break;
      }
      if (looksLikeAuthFailure(e)) refused.add(run.athlete_id);
      const age = Date.now() - Date.parse(run.created_at ?? '');
      if (errorStatus(e) === 404 || !(age < GIVE_UP_MS)) {
        await supabase.from('athlete_activities').update({ has_polyline: false }).eq('id', run.id);
        result.gaveUp++;
      } else {
        result.failed++;
      }
    }
  }
  await persistRefreshedGarminTokensForAll(supabase, clients);
  return result;
}

/** The sync's own per-run reading, onto the row it already stored. Throws unless Garmin answered. */
async function completeRun(supabase: SupabaseClient, client: GarminClient, run: UnreadRun, noGps: boolean): Promise<void> {
  const stopIfLimited = () => { if (client.rateLimited) throw new Error('Garmin rate limited'); };
  const id = run.garmin_activity_id;

  const details = await client.getActivityDetails(id, 12000);
  let detail: Record<string, unknown> | null = null;
  try { detail = await client.getActivityFull(id); } catch { /* the trace carries most of it */ }
  stopIfLimited();
  const mapped = mapActivityDetail(detail, {}, polylineFromDetails(details));

  // The other two answer [] on any error, so a 429 is asked of the client.
  const lapDTOs = mapped.lap_count === 1 ? [] : await client.getActivitySplits(id);
  stopIfLimited();
  const keepLaps = lapsWorthStoring(lapDTOs);
  const laps = keepLaps ? narrowLaps(lapDTOs) : [];
  const workout = laps.some((l) => l.wktStepIndex != null) || mapped.garmin_workout_id
    ? narrowExecutedWorkout(await client.getActivityWorkout(id))
    : null;
  stopIfLimited();
  const title = workout ? workoutTitleOf(laps as never, workout as never) : null;

  await saveActivityStream(supabase, {
    activityId: run.id,
    garminActivityId: id,
    source: 'garmin',
    stream: parseActivityStream(details, run.distance ?? undefined),
    laps: keepLaps ? lapDTOs : null,
  });

  const read = {
    ...mapped,
    ...(laps.length ? { laps } : {}),
    ...(workout ? { executed_workout: workout } : {}),
    ...(title ? { workout_title: title } : {}),
  };
  // Null is "Garmin did not say", never "clear what the list row gave".
  let update: Record<string, unknown> = Object.fromEntries(Object.entries(read).filter(([, v]) => v != null));
  // S5: a U21 youth's run stores no point or place, and is done all the same.
  if (noGps) update = { ...omitStoredGps(update), has_polyline: false };

  // Last, because this is what takes the run off the list.
  let { error } = await supabase.from('athlete_activities').update(update).eq('id', run.id);
  for (const column of OPTIONAL_COLUMNS) {
    if (!error || !isMissingColumn(error, column)) continue;
    update = withoutColumns([update], [column])[0];
    ({ error } = await supabase.from('athlete_activities').update(update).eq('id', run.id));
  }
  if (error) throw error;
}
