import { beforeEach, describe, expect, it, vi } from 'vitest';
import { failingReads } from './helpers/failing-reads';
import { createMemoryDb } from './helpers/memory-db';

/** R119-09: "my races" and the tests from the watch when a read failed: an error or a mark, not "none". */

let db: ReturnType<typeof createMemoryDb>;
let fails = '';
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => failingReads(db.client as never, (table) => table === fails) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 't1' } }) }));
vi.mock('@/lib/packs/race-access-server', () => ({ resolveRaceSeat: async () => 'self' }));
vi.mock('@/lib/academy/pairing-server', () => ({ mayCoach: async () => true }));
const races = await import('@/app/api/academy/my-races/route');
const watch = await import('@/app/api/academy/tests/watch/route');
const SCHEMA = {
  athlete_races: ['id', 'athlete_id', 'name', 'race_date', 'distance_m', 'goal_sec', 'created_by', 'coach_seen_at', 'updated_at'],
  race_plans: ['race_id'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'activity_name', 'activity_type', 'source', 'distance', 'duration', 'moving_duration', 'average_hr', 'laps'],
  academy_tests: ['athlete_id', 'test_date', 'protocol'],
};
const world = (schema: Record<string, string[]>) => {
  db = createMemoryDb({ schema });
  db.tables.athlete_races?.push({ id: 'r1', athlete_id: 't1', name: 'Tel Aviv', race_date: '2027-02-20', distance_m: 42195, goal_sec: null, created_by: 't1', coach_seen_at: null });
  db.tables.race_plans?.push({ race_id: 'r1' });
  db.tables.academy_tests?.push({ athlete_id: 't1', test_date: '2026-11-01', protocol: '30min' });
};
const read = async (p: Promise<Response>) => { const res = await p; return { status: res.status, body: await res.json() }; };
const list = () => read(races.GET(new Request('http://x/api/academy/my-races')));
const tests = () => read(watch.GET(new Request('http://x/api/academy/tests/watch')));

beforeEach(() => {
  fails = '';
  world(SCHEMA);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('my races', () => {
  it('all read: the race and its plan, no mark', async () => {
    const { body } = await list();
    expect(body.races).toMatchObject([{ id: 'r1', hasPlan: true }]);
    expect(body).not.toHaveProperty('plansUnread');
  });

  it('the races were not read: an error, not "no races" and not "not here yet"', async () => {
    fails = 'athlete_races';
    const { status, body } = await list();
    expect(status).toBe(500);
    expect(body).not.toHaveProperty('races');
  });

  it('no table yet: as before', async () => {
    world(Object.fromEntries(Object.entries(SCHEMA).filter(([table]) => table !== 'athlete_races')));
    expect(await list()).toEqual({ status: 200, body: { races: [], migrationPending: true } });
  });

  it('the plans were not read: the race stands, with a mark', async () => {
    fails = 'race_plans';
    expect(await list()).toMatchObject({ status: 200, body: { races: [{ id: 'r1' }], plansUnread: true } });
  });

  it('a change saved while its plan was not read: saved, with a mark', async () => {
    fails = 'race_plans';
    const res = await read(races.PATCH(new Request('http://x/api/academy/my-races?id=r1', { method: 'PATCH', body: JSON.stringify({ name: 'Eilat' }) })));
    expect(res).toMatchObject({ status: 200, body: { race: { name: 'Eilat' }, plansUnread: true } });
  });

  it('before migration 472 a race is added and changed, its emoji alone is not kept', async () => {
    const post = await read(races.POST(new Request('http://x/api/academy/my-races', { method: 'POST', body: JSON.stringify({ name: 'Eilat', date: '2027-01-15', distanceM: 10000, emoji: '🌊' }) })));
    expect(post.status).toBe(201);
    expect(post.body.race).toEqual(expect.objectContaining({ name: 'Eilat', emoji: null }));
    const patch = await read(races.PATCH(new Request('http://x/api/academy/my-races?id=r1', { method: 'PATCH', body: JSON.stringify({ name: 'Eilat', emoji: '🌊' }) })));
    expect(patch.status).toBe(200);
    expect(patch.body.race).toEqual(expect.objectContaining({ name: 'Eilat', emoji: null }));
  });
  it('a race to delete that was not read: an error, not "not found", and it stays', async () => {
    fails = 'athlete_races';
    const { status } = await read(races.DELETE(new Request('http://x/api/academy/my-races?id=r1', { method: 'DELETE' })));
    expect(status).toBe(500);
    expect(db.tables.athlete_races).toHaveLength(1);
  });
});

describe('tests from the watch', () => {
  it('all read: the test on record is named', async () => {
    expect((await tests()).body.recorded).toEqual(['2026-11-01:30min']);
  });

  it('the tests on record were not read: an error, so a saved run is not offered again', async () => {
    fails = 'academy_tests';
    const { status, body } = await tests();
    expect(status).toBe(500);
    expect(body).not.toHaveProperty('candidates');
  });
});
