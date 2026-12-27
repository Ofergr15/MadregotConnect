// S22: a failed read is never "there is none" to a screen that saves the whole thing back, and a
// save touches only what it was sent. Synthetic people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const GOAL_COLS = ['athlete_id', 'goal_type', 'target_race', 'target_race_date', 'goal_time_sec', 'updated_by', 'updated_at', 'event_id', 'distance_km', 'location', 'date_is_estimate', 'result_sec'];
const PLAN_COLS = ['race_id', 'goal_sec', 'segments', 'fuel', 'note', 'author_id', 'sent_at', 'updated_at'];
const TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' };

let mem = createMemoryDb({ schema: {} });
/** Tables whose reads fail (writes still go through), as a timeout does. */
let failing = new Set<string>();
const failed = () => { const q: Record<string, unknown> = {}; for (const m of ['eq', 'in', 'order', 'limit', 'gte']) q[m] = () => q; q.maybeSingle = async () => ({ data: null, error: TIMEOUT }); q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: TIMEOUT }).then(ok); return q; };
const client = { from: (t: string) => { const q = mem.client.from(t); return failing.has(t) ? new Proxy(q, { get: (o, k) => (k === 'select' ? failed : (v => (typeof v === 'function' ? v.bind(o) : v))((o as Record<PropertyKey, unknown>)[k])) }) : q; } };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => client }));
const E1 = '00000000-0000-4000-8000-0000000000e1';
let caller = { athleteId: 'coach', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false, canApprove: false };
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/auth/require-approver', () => ({ requireApprover: async () => ({ denied: null, email: 'a@x' }) }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), mayCoach: async () => true }));
vi.mock('@/lib/packs/race-access-server', () => ({ resolveRaceSeat: async () => 'coach' }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn() }));

const { COACH_ID } = await import('@/lib/constants');
const goalRoute = await import('@/app/api/academy/goal/route');
const planRoute = await import('@/app/api/academy/race-plan/route');
const { loadGoals } = await import('@/lib/academy/goal-server');

const seed = (opts: { goals?: boolean; plans?: boolean } = {}) => {
  mem = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'coach_id', 'is_academy', 'academy_coach_id'], events: ['id', 'name', 'date', 'location', 'distances', 'kind'],
      academy_candidates: ['id', 'athlete_id'], academy_characterizations: ['candidate_id', 'goal_type', 'target_race', 'target_race_date'], academy_tests: ['athlete_id'],
      athlete_races: ['id', 'athlete_id'], app_settings: ['key', 'value', 'updated_at'],
      ...(opts.goals === false ? {} : { academy_goals: GOAL_COLS }), ...(opts.plans === false ? {} : { race_plans: PLAN_COLS }),
    },
    unique: { academy_goals: [['athlete_id']], race_plans: [['race_id']], app_settings: [['key']] },
  });
  mem.tables.athletes.push({ id: 't1', name: 'T', coach_id: COACH_ID, is_academy: true, academy_coach_id: null }, { id: 'coach', name: 'C', coach_id: COACH_ID, is_academy: false, academy_coach_id: null });
  mem.tables.athlete_races.push({ id: 'r1', athlete_id: 't1' });
};
const STORED = { athlete_id: 't1', goal_type: 'full', target_race: 'Race A', target_race_date: '2027-01-15', goal_time_sec: 11700, event_id: null, distance_km: 42.2, location: 'By the sea', date_is_estimate: true, result_sec: null as number | null };
const call = (path: string, method = 'GET', body?: unknown) => new Request(`https://x.test${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });

beforeEach(() => { vi.restoreAllMocks(); vi.spyOn(console, 'error').mockImplementation(() => {}); failing = new Set(); seed(); caller = { ...caller, canApprove: false }; });

describe('a goal that could not be read', () => {
  const get = () => goalRoute.GET(call('/api/academy/goal?athleteId=t1'));

  it('is an error, not "none"', async () => {
    mem.tables.academy_goals.push({ ...STORED });
    failing.add('academy_goals');
    const res = await get();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Failed to load' });
  });

  it('the call\'s answers failing is an error too, while they are the only goal there could be', async () => {
    failing.add('academy_candidates');
    expect((await get()).status).toBe(500);
    mem.tables.academy_goals.push({ ...STORED });
    expect((await get()).status).toBe(200);
  });

  it('no goal, and no table yet, stay "none"', async () => {
    expect(await (await get()).json()).toMatchObject({ source: 'none', stored: true });
    seed({ goals: false });
    expect(await (await get()).json()).toMatchObject({ source: 'none', stored: false });
  });

  it('a list is not answered as "nobody has a goal"', async () => {
    failing.add('academy_goals');
    await expect(loadGoals(client as never, ['t1'])).rejects.toMatchObject({ code: '57014' });
  });
});

describe('PUT /api/academy/goal', () => {
  const put = (body: object) => goalRoute.PUT(call('/api/academy/goal', 'PUT', { athleteId: 't1', ...body }));
  /** What the coach's form in the app sends: every field it shows, none that it does not. */
  const COACH = { goalType: 'full', targetRace: 'Race A', targetRaceDate: '2027-01-15', goalTimeSec: 11400, eventId: null, distanceKm: 42.195 };

  it('the coach\'s form changes the time; the place, the estimate and the result stay', async () => {
    mem.tables.academy_goals.push({ ...STORED, result_sec: 11900 });
    const res = await put(COACH);
    expect(res.status).toBe(200);
    expect(mem.tables.academy_goals).toEqual([expect.objectContaining({ goal_time_sec: 11400, location: 'By the sea', date_is_estimate: true, result_sec: 11900 })]);
    expect((await res.json()).goal).toMatchObject({ goalTimeSec: 11400, location: 'By the sea', dateIsEstimate: true });
  });

  it('an explicit null clears', async () => {
    mem.tables.academy_goals.push({ ...STORED });
    await put({ ...COACH, location: null, dateIsEstimate: null, targetRace: null });
    expect(mem.tables.academy_goals[0]).toMatchObject({ location: null, date_is_estimate: false, target_race: null });
  });

  it('one field alone leaves the rest', async () => {
    mem.tables.academy_goals.push({ ...STORED });
    await put({ goalTimeSec: 12000 });
    expect(mem.tables.academy_goals[0]).toMatchObject({ ...STORED, goal_time_sec: 12000 });
  });

  it('a goal for another race starts without the old result', async () => {
    mem.tables.academy_goals.push({ ...STORED, result_sec: 11900 });
    await put({ ...COACH, targetRace: 'Race B', targetRaceDate: '2027-10-01' });
    expect(mem.tables.academy_goals[0]).toMatchObject({ target_race: 'Race B', result_sec: null });
  });

  it('the old race\'s place does not follow the goal to another race', async () => {
    mem.tables.academy_goals.push({ ...STORED });
    const res = await put({ ...COACH, targetRace: 'Race B', targetRaceDate: '2027-10-01' });
    expect(mem.tables.academy_goals[0]).toMatchObject({ target_race: 'Race B', location: null, date_is_estimate: false });
    expect((await res.json()).goal).toMatchObject({ location: null });
    // The same club race under another name is the same place.
    mem.tables.academy_goals[0] = { ...STORED, event_id: E1 };
    await put({ ...COACH, eventId: E1, targetRace: 'Race A 2027' });
    expect(mem.tables.academy_goals[0]).toMatchObject({ target_race: 'Race A 2027', location: 'By the sea' });
  });

  it('an exact day takes "only the month is known" off; the place stays', async () => {
    mem.tables.academy_goals.push({ ...STORED });
    await put({ ...COACH, targetRaceDate: '2027-01-22' });
    expect(mem.tables.academy_goals[0]).toMatchObject({ target_race_date: '2027-01-22', date_is_estimate: false, location: 'By the sea' });
  });

  it('nothing is written when the stored goal cannot be read', async () => {
    mem.tables.academy_goals.push({ ...STORED });
    failing.add('academy_goals');
    expect((await put(COACH)).status).toBe(500);
    expect(mem.tables.academy_goals).toEqual([STORED]);
  });

  it('a first goal, and no table yet, as before', async () => {
    expect((await put(COACH)).status).toBe(200);
    expect(mem.tables.academy_goals[0]).toMatchObject({ location: null, date_is_estimate: false });
    seed({ goals: false });
    expect((await put(COACH)).status).toBe(503);
  });
});

describe('/api/academy/race-plan', () => {
  const PLAN = { goalSec: 10800, segments: [{ toM: 42195, paceSec: 255 }], fuel: [], note: 'n' };
  const get = () => planRoute.GET(call('/api/academy/race-plan?race=r1'));
  const put = () => planRoute.PUT(call('/api/academy/race-plan?race=r1', 'PUT', PLAN));

  it('a failed read is an error; no plan, and no table yet, are null', async () => {
    expect(await (await get()).json()).toEqual({ plan: null });
    failing.add('race_plans');
    expect((await get()).status).toBe(500);
    failing.clear();
    seed({ plans: false });
    expect(await (await get()).json()).toEqual({ plan: null });
  });

  it('a race that cannot be read is an error, not "no such race"', async () => {
    failing.add('athlete_races');
    expect((await get()).status).toBe(500);
    expect((await put()).status).toBe(500);
    expect(mem.tables.race_plans).toEqual([]);
  });

  it('a saved plan is answered as saved even when reading it back fails', async () => {
    failing.add('race_plans');
    const res = await put();
    expect(res.status).toBe(200);
    expect((await res.json()).plan).toMatchObject({ raceId: 'r1', goalSec: 10800, note: 'n' });
    expect(mem.tables.race_plans).toHaveLength(1);
  });
});

describe('GET /api/reminder-config on two servers', () => {
  const instance = async () => { vi.resetModules(); return import('@/app/api/reminder-config/route'); };
  const hour = async (m: { GET: (r: Request) => Promise<Response> }) => (await (await m.GET(call('/api/reminder-config'))).json()).config.workoutHour;

  it('whoever may save reads what was saved elsewhere; members may share the memo', async () => {
    const a = await instance();
    const b = await instance();
    expect(await hour(b)).toBe(18);
    expect((await a.PUT(call('/api/reminder-config', 'PUT', { config: { workoutHour: 20 } }))).status).toBe(200);
    expect(await hour(b)).toBe(18);
    caller = { ...caller, canApprove: true };
    expect(await hour(b)).toBe(20);
    // And what they read is what everybody on that server gets from then on.
    caller = { ...caller, canApprove: false };
    expect(await hour(b)).toBe(20);
  });
});
