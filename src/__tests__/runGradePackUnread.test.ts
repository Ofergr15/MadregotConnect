// Run analysis, run details and similar runs when the runner's pack can't be read: the run is there and
// nothing on it is graded. It was graded by the middle pack's paces, which may be another pack's.
// The real routes on an in-memory database, synthetic people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';
import { failingReads, filtersBy, type ReadCall } from './helpers/failing-reads';

const RUN = '00000000-0000-4000-8000-0000000000aa';
const PAST = '00000000-0000-4000-8000-0000000000ab';
const state = vi.hoisted(() => ({ fails: (() => false) as (table: string, calls: unknown[]) => boolean }));
const mem = createMemoryDb({
  schema: {
    athletes: ['id', 'name', 'avatar_url', 'group_id', 'status', 'approved', 'is_test_account', 'hr_trace_public', 'birth_date', 'gender'],
    groups: ['id', 'name', 'pace_profile', 'coach_id'],
    athlete_pack_history: ['id', 'athlete_id', 'group_id', 'from_date', 'created_at'],
    athlete_activities: ['id', 'athlete_id', 'start_time', 'activity_name', 'activity_type', 'distance', 'duration', 'moving_duration', 'elapsed_duration',
      'average_pace', 'average_hr', 'max_hr', 'calories', 'elevation_gain', 'start_lat', 'start_lng', 'laps', 'splits', 'gps_points', 'has_polyline', 'executed_workout',
      'training_effect', 'source', 'strava_activity_id', 'garmin_activity_id', 'avg_cadence', 'avg_stride_length', 'vo2max', 'lap_count', 'location_name',
      'perceived_rpe', 'perceived_feel', 'shoe_id', 'exercise_sets', 'strength_hr', 'suffer_score', 'strava_gpx_url', 'strava_private'],
    feed_items: ['id', 'activity_id', 'visibility', 'payload'],
  },
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => failingReads(mem.client, (t, c) => state.fails(t, c)) }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({
  ...(await o<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'f', isStaff: false, isSuperUser: false } }),
}));

type Lap = { distance: number; duration: number; averageHR: number; maxHR: number; intensityType: string; wktStepIndex: number };
/** 4 × 1000 m at 3:30, each with a 400 m jog, as the watch stamps the laps. */
const LAPS: Lap[] = [{ distance: 2000, duration: 600, averageHR: 135, maxHR: 142, intensityType: 'WARMUP', wktStepIndex: 0 }];
for (let i = 0; i < 4; i++) {
  LAPS.push({ distance: 1000, duration: 210, averageHR: 170, maxHR: 176, intensityType: 'ACTIVE', wktStepIndex: 1 });
  LAPS.push({ distance: 400, duration: 150, averageHR: 140, maxHR: 150, intensityType: 'RECOVERY', wktStepIndex: 2 });
}
// Pack 1 at 3:30, pack 2 at 3:50, pack 3 at 4:10: a rep at 3:30 is on target for pack 1 alone.
const STEPS = [
  { stepIndex: 0, intensity: 'WARMUP', distanceM: 2000 },
  { stepIndex: 1, intensity: 'INTERVAL', distanceM: 1000, notes: '3:30 (3:50) ((4:10))' },
  { stepIndex: 2, intensity: 'RECOVERY', distanceM: 400 },
  { stepIndex: 3, iterations: 4, repeatFrom: 1 },
];
const T: number[] = [], D: number[] = [], HR: number[] = [], CAD: number[] = [];
for (const l of LAPS) for (let s = 0; s < l.duration; s++) {
  T.push(T.length + 1); D.push((D.at(-1) ?? 0) + l.distance / l.duration); HR.push(l.averageHR); CAD.push(180);
}
vi.mock('@/lib/garmin/stream-store', () => ({ loadActivityStream: async () => ({ series: { t: T, d: D, hr: HR, cad: CAD }, laps: LAPS }) }));

const run = (id: string, day: string) => ({
  id, athlete_id: 'f', start_time: `${day}T06:00:00+00:00`, activity_type: 'running', activity_name: 'Run', distance: 7600, duration: 2040,
  average_pace: 268, average_hr: 150, laps: LAPS, executed_workout: { steps: STEPS }, source: 'garmin',
});
const routes = {
  analysis: async () => (await import('@/app/api/activities/analysis/route')).GET(new Request(`http://x/api/activities/analysis?activityId=${RUN}`)),
  details: async () => (await import('@/app/api/activities/details/route')).GET(new Request(`http://x/api/activities/details?activityId=${RUN}`)),
  similar: async () => (await import('@/app/api/activities/similar/route')).GET(new Request(`http://x/api/activities/similar?id=${RUN}`)),
};
async function open(route: keyof typeof routes) {
  const res = await routes[route]();
  expect(res.status).toBe(200);
  return { body: await res.json(), cache: res.headers.get('Cache-Control') };
}

const packs = (t: string) => t === 'groups';
const runnersRow = (t: string, c: unknown[]) => t === 'athletes' && filtersBy(c as ReadCall[], 'eq', 'id')
  && (c as ReadCall[]).some(([m, a]) => m === 'select' && a[0] === 'group_id');
const moves = (t: string) => t === 'athlete_pack_history';
const UNREAD: Array<[string, (t: string, c: unknown[]) => boolean]> = [['the packs', packs], ["the runner's row", runnersRow], ['the pack moves', moves]];

beforeEach(() => {
  for (const t of Object.values(mem.tables)) t.length = 0;
  state.fails = () => false;
  for (const [id, goal] of [['slow', '2:45'], ['fast', '2:30'], ['mid', '2:35']]) mem.tables.groups.push({ id, name: id, coach_id: COACH_ID, pace_profile: { marathonGoal: `SUB ${goal}` } });
  mem.tables.athletes.push({ id: 'f', name: 'f', group_id: 'fast', status: 'active', approved: true, is_test_account: false });
  mem.tables.athlete_activities.push(run(RUN, '2026-11-19'), run(PAST, '2026-11-12'));
});

describe('everything read: graded by the runner\'s own pack, as before', () => {
  it('analysis', async () => {
    const { body, cache } = await open('analysis');
    expect(body.workout).toMatchObject({ hit: 4, avgTarget: 210 });
    expect(body.workout.reps.map((r: { target: number; onTarget: boolean }) => [r.target, r.onTarget])).toEqual(Array(4).fill([210, true]));
    expect(body.workout.rows.find((r: { group: string }) => r.group === 'main')).toMatchObject({ lo: 210, hi: 210, ok: 4 });
    expect(body).not.toHaveProperty('verdictHidden');
    expect(cache).toBe('private, max-age=300');
  });
  it('details', async () => {
    expect((await open('details')).body.repTarget).toEqual({ pace: 210, min: 210, max: 250, meters: 1000, reps: 4 });
  });
  it('similar', async () => {
    expect((await open('similar')).body.sessions.map((s: { id: string; repsOnTarget: number; repsTotal: number }) => [s.id, s.repsOnTarget, s.repsTotal])).toEqual([[PAST, 4, 4], [RUN, 4, 4]]);
  });
  it('a runner with no pack is still graded by the middle one', async () => {
    mem.tables.athletes[0].group_id = null;
    expect((await open('analysis')).body.workout).toMatchObject({ hit: 0, avgTarget: 230 });
    expect((await open('details')).body.repTarget.pace).toBe(230);
    expect((await open('similar')).body.sessions[0].repsOnTarget).toBe(0);
  });
});

describe.each(UNREAD)('%s not read: the run is there and nothing is graded', (_what, fails) => {
  it('analysis: the form a teammate gets, all the rest the same, and never kept', async () => {
    const read = (await open('analysis')).body;
    state.fails = fails;
    const { body, cache } = await open('analysis');
    expect(body.verdictHidden).toBe(true);
    expect(body.workout).toMatchObject({ title: read.workout.title, avgPace: 210, hit: 0, avgTarget: null });
    expect(body.workout.reps.map((r: { pace: number; target: null; onTarget: null }) => [r.pace, r.target, r.onTarget])).toEqual(Array(4).fill([210, null, null]));
    expect(body.workout.rows.every((r: { lo: null; ok: number; slow: number; fast: number }) => r.lo === null && !r.ok && !r.slow && !r.fast)).toBe(true);
    const rest = (b: Record<string, unknown>) => ({ ...b, workout: null, verdictHidden: null });
    expect(rest(body)).toEqual(rest(read));
    expect(read.recovery.length).toBe(4);
    expect(cache).toBe('no-store');
  });
  it('details: no target for the reps, the rest the same', async () => {
    const read = (await open('details')).body;
    state.fails = fails;
    expect((await open('details')).body).toEqual({ ...read, repTarget: null });
  });
  it('similar: the same sessions, without how many reps were on target', async () => {
    const read = (await open('similar')).body;
    state.fails = fails;
    expect((await open('similar')).body).toEqual({ ...read, sessions: read.sessions.map((s: object) => ({ ...s, repsOnTarget: null })) });
  });
});

// The watch had the paces of the pack of that day; the screens took today's.
describe('a runner who moved pack: each run by the pack of its own day', () => {
  /** From pack 1 to pack 3 on `day`. */
  const movedOn = (day: string) => {
    mem.tables.athletes[0].group_id = 'slow';
    mem.tables.athlete_pack_history.push(
      { id: 'h1', athlete_id: 'f', group_id: 'fast', from_date: '2000-01-01', created_at: `${day}T08:00:00Z` },
      { id: 'h2', athlete_id: 'f', group_id: 'slow', from_date: day, created_at: `${day}T08:00:00Z` },
    );
  };
  const onTarget = async () => (await open('similar')).body.sessions.map((s: { id: string; repsOnTarget: number }) => [s.id, s.repsOnTarget]);

  it('moved the day after the run: still by the pack it was run in', async () => {
    movedOn('2026-11-20');
    expect((await open('analysis')).body.workout).toMatchObject({ hit: 4, avgTarget: 210 });
    expect((await open('details')).body.repTarget.pace).toBe(210);
    expect(await onTarget()).toEqual([[PAST, 4], [RUN, 4]]);
  });
  it('moved on the day of the run: that run by the new pack, last week\'s by the old one', async () => {
    movedOn('2026-11-19');
    expect((await open('analysis')).body.workout).toMatchObject({ hit: 0, avgTarget: 250 });
    expect((await open('details')).body.repTarget.pace).toBe(250);
    expect(await onTarget()).toEqual([[PAST, 4], [RUN, 0]]);
  });
});
