import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/** Runs a sync stored from the list alone after a Garmin 429: a few a tick, until none wait. */
const g = vi.hoisted(() => ({ calls: [] as string[], fail: new Map<number, Error>(), treadmill: new Set<number>() }));
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class {
    rateLimited = false;
    constructor(_auth: unknown, public who: string) {}
    async getActivityDetails(id: number) {
      g.calls.push(`${this.who}:${id}`);
      const e = g.fail.get(id);
      if (e) { this.rateLimited = e.message.includes('(429)'); throw e; }
      return g.treadmill.has(id) ? {} : { geoPolylineDTO: { polyline: [{ lat: 32.1, lon: 34.8 }, { lat: 32.2, lon: 34.9 }] } };
    }
    async getActivityFull() { return { summaryDTO: { lapCount: 2, averageRunCadence: 178 } }; }
    async getActivitySplits() { return [{ lapIndex: 1, distance: 1000, duration: 240 }, { lapIndex: 2, distance: 1000, duration: 250 }]; }
    async getActivityWorkout() { return []; }
  },
}));
vi.mock('@/lib/youth/no-gps-store', async (orig) => ({ ...(await orig<object>()), youthGpsStoreGuard: async () => (id: string) => id === 'youth' }));
const { completeUnreadRuns, RUNS_PER_TICK, GIVE_UP_MS } = await import('@/lib/garmin/unread-runs');
const { garminBrakeRemaining, resetGarminBrake, tripGarminBrake } = await import('@/lib/garmin/auth-guard');

let db: ReturnType<typeof createMemoryDb>;
const tick = () => completeUnreadRuns(db.client as never);
const row = (id: number) => db.tables.athlete_activities.find((r) => r.garmin_activity_id === id)!;
/** Smaller `ago` = newer run. */
const run = (id: number, athlete: string, ago: number, over: Record<string, unknown> = {}) => db.tables.athlete_activities.push({
  id: `row-${id}`, athlete_id: athlete, garmin_activity_id: id, distance: 2000, start_time: new Date(Date.now() - ago * 86_400_000).toISOString(),
  created_at: new Date().toISOString(), gps_points: null, has_polyline: null, ...over,
});
const member = (id: string, over: Record<string, unknown> = {}) => db.tables.athletes.push({ id, garmin_auth: 'x', status: 'active', garmin_auth_failed_at: null, garmin_last_sync_at: null, ...over });

beforeEach(() => {
  g.calls = []; g.fail.clear(); g.treadmill.clear(); resetGarminBrake();
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'garmin_auth', 'status', 'garmin_auth_failed_at', 'garmin_last_sync_at'],
      athlete_activities: ['id', 'athlete_id', 'garmin_activity_id', 'distance', 'start_time', 'created_at', 'gps_points', 'has_polyline', 'laps', 'lap_count',
        'avg_cadence', 'start_lat', 'start_lng', 'end_lat', 'end_lng', 'executed_workout', 'workout_title'],
      activity_streams: ['activity_id', 'garmin_activity_id', 'source', 'sample_count', 'interval_sec', 'metrics', 'series', 'laps', 'unit_correction', 'fetched_at'],
    },
    unique: { activity_streams: [['activity_id']] },
  });
  member('a');
});

describe('completeUnreadRuns', () => {
  it('fills the map and the laps, and then has nothing to do', async () => {
    run(1, 'a', 0);
    expect(await tick()).toMatchObject({ completed: 1 });
    expect(row(1)).toMatchObject({ has_polyline: true, avg_cadence: 178 });
    expect(row(1).gps_points).toHaveLength(2);
    expect(row(1).laps).toHaveLength(2);
    expect(await tick()).toBeNull();
    expect(g.calls).toEqual(['a:1']);
  });

  it('99 runs of a first sync: newest first, a fixed number a tick, all done in 20 ticks', async () => {
    for (let i = 1; i <= 99; i++) run(i, 'a', i);
    await tick();
    expect(g.calls).toEqual(Array.from({ length: RUNS_PER_TICK }, (_, i) => `a:${i + 1}`));
    let ticks = 1;
    while (await tick()) ticks++;
    expect(ticks).toBe(20);
    expect(g.calls).toHaveLength(99);
  });

  it('two members at once: the newest runs of both come first', async () => {
    member('b');
    for (let i = 0; i < 10; i++) { run(100 + i, 'a', i); run(200 + i, 'b', i + 0.5); }
    await tick();
    expect(g.calls).toEqual(['a:100', 'b:200', 'a:101', 'b:201', 'a:102']);
  });

  it('a treadmill run is asked once and stored as having no route', async () => {
    g.treadmill.add(1); run(1, 'a', 0);
    await tick();
    expect(row(1)).toMatchObject({ gps_points: [], has_polyline: false });
    expect(await tick()).toBeNull();
  });

  it('a 429 sets the brake, stops the pass and keeps the run waiting; nothing is asked while braked', async () => {
    run(1, 'a', 0); run(2, 'a', 1);
    g.fail.set(1, new Error('ERROR: (429), Too Many Requests, {}'));
    expect(await tick()).toMatchObject({ completed: 0, rateLimited: true });
    expect(garminBrakeRemaining()).toBeGreaterThan(0);
    expect(await tick()).toBeNull();
    expect(g.calls).toEqual(['a:1']);
    expect(row(1).has_polyline).toBeNull();
    resetGarminBrake(); g.fail.clear();
    expect(await tick()).toMatchObject({ completed: 2 });
  });

  it('a run Garmin does not know is let go at once; another failure is retried for two days', async () => {
    run(1, 'a', 0); run(2, 'a', 1); run(3, 'a', 2, { created_at: new Date(Date.now() - GIVE_UP_MS - 1000).toISOString() });
    g.fail.set(1, new Error('ERROR: (404), Not Found, {}'));
    for (const id of [2, 3]) g.fail.set(id, new Error('ERROR: (500), Internal Server Error, {}'));
    expect(await tick()).toEqual({ completed: 0, gaveUp: 2, failed: 1 });
    expect([1, 2, 3].map((id) => row(id).has_polyline)).toEqual([false, null, false]);
    expect(row(3).gps_points).toBeNull();
  });

  it('a disconnected or refused member does not hold up the others', async () => {
    member('gone', { garmin_auth: null }); member('b');
    for (let i = 0; i < 8; i++) { run(100 + i, 'gone', 0); run(200 + i, 'b', 1 + i); }
    for (let i = 0; i < 8; i++) g.fail.set(200 + i, new Error('ERROR: (401), Unauthorized, {}'));
    run(1, 'a', 30);
    expect(await tick()).toMatchObject({ completed: 1, failed: 1 });
    expect(g.calls).toEqual(['b:200', 'a:1']);
  });

  it('leaves alone the old runs that say false, and Strava rows', async () => {
    run(1, 'a', 0, { has_polyline: false }); run(-5, 'a', 0);
    expect(await tick()).toBeNull();
    expect(g.calls).toEqual([]);
  });

  it("completes a youth's run without storing where it was", async () => {
    member('youth'); run(1, 'youth', 0);
    await tick();
    expect(row(1)).toMatchObject({ gps_points: null, has_polyline: false });
    expect(row(1).start_lat).toBeUndefined();
    expect(row(1).laps).toHaveLength(2);
  });

  it('starts nothing when the tick has no time left', async () => {
    run(1, 'a', 0);
    await completeUnreadRuns(db.client as never, () => false);
    expect(g.calls).toEqual([]);
  });

  it('starts nothing while the brake is on', async () => {
    run(1, 'a', 0); tripGarminBrake();
    expect(await tick()).toBeNull();
    expect(g.calls).toEqual([]);
  });
});
