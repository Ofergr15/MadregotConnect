import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/** The trainee's own answers and the coach's call share a row: a save says which answers it was filled over. Invented people only. */
let mem: ReturnType<typeof createMemoryDb>;
let viewing = false;
/** Who asks: the trainee, or their coach. */
let asCoach = false;
const told: string[] = [];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<object>()), COACH_ID: 'club' }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async (o: { athleteId: string }) => { told.push(o.athleteId); } }));
vi.mock('@/lib/academy/trainee-coaches', () => ({ coachIdsOf: async () => ['coach-1'] }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => (asCoach ? { denied: null, caller: { athleteId: 'coach-1', email: 'coach@example.com', role: 'academy_coach', roles: ['academy_coach'], isStaff: true, isSuperUser: false } } : { denied: null, caller: { athleteId: 't1', email: 'trainee@example.com', role: 'runner', roles: ['runner'], isStaff: false, isSuperUser: false, ...(viewing ? { viewingAsBy: 'admin@example.com' } : {}) } }),
}));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), visibleTraineeIds: async () => new Set(['t1']) }));
const { GET, PUT } = await import('@/app/api/academy/characterization/self/route');
const planInputs = await import('@/app/api/academy/plan-inputs/route');

const TABLE = 'academy_characterizations';
const T0 = '2026-12-01T08:00:00.123456+00:00', T1 = '2026-12-01T09:00:00+00:00';
const PRIVATE = { goal_type: 'full', target_race: 'Race One', fit: 'no', watch: 'Coros', years_running: 7, pr_distance_m: 5000, pr_time_sec: 1234, recorded_by: 'coach@example.com' };
const url = 'http://localhost/api/academy/characterization/self';
const put = async (body: object) => {
  const res = await PUT(new Request(url, { method: 'PUT', body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
};
const read = async () => (await GET(new Request(url))).json();
const stored = () => mem.tables[TABLE];
const coachSaves = () => Object.assign(stored()[0], { available_days: [1, 3, 5], weekly_km: 42, limitations: 'knee', updated_at: T1 });
const MINE = { availableDays: [0, 6], weeklyKm: 20 };

beforeEach(() => {
  told.length = 0;
  mem = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'email', 'is_academy', 'academy_coach_id', 'coach_id'],
      academy_candidates: ['id', 'athlete_id', 'name', 'source', 'accepted_at'],
      athlete_activities: ['athlete_id', 'distance', 'start_time'],
      [TABLE]: ['id', 'candidate_id', 'available_days', 'weekly_km', 'limitations', 'target_race_date', 'updated_at', ...Object.keys(PRIVATE)],
    },
    unique: { [TABLE]: [['candidate_id']] },
  });
  mem.tables.athletes = [{ id: 't1', name: 'Test Trainee', is_academy: true, academy_coach_id: 'coach-1', coach_id: 'club' }];
  mem.tables.academy_candidates = [{ id: 'c1', athlete_id: 't1' }];
  mem.tables[TABLE] = [{ id: 'r1', candidate_id: 'c1', available_days: [], weekly_km: null, limitations: null, updated_at: T0, ...PRIVATE }];
});

describe('"view as" the trainee', () => {
  it('the limitations are left out, the rest is as before', async () => {
    coachSaves();
    const own = await read();
    expect(own.limitations).toBe('knee');
    viewing = true;
    try { expect(await read()).toEqual({ ...own, limitations: null }); } finally { viewing = false; }
  });
});

describe('the coach saved while the trainee was filling', () => {
  it('nothing is written, nobody is told, and the answers that stand come back', async () => {
    const { updatedAt } = await read();
    expect(updatedAt).toBe(T0);
    coachSaves();
    const before = structuredClone(stored());
    const out = await put({ ...MINE, limitations: 'old', updatedAt });
    expect(out.status).toBe(409);
    expect(stored()).toEqual(before);
    expect(told).toEqual([]);
    // Exactly the trainee's own fields: nothing of the coach's part of the row.
    expect(out.body).toEqual({
      error: expect.any(String), code: 'characterization_changed',
      characterization: { availableDays: [1, 3, 5], weeklyKm: 42, limitations: 'knee', updatedAt: T1 },
    });
  });
  it('the first answers of all: refused when the coach made the row first', async () => {
    coachSaves();
    expect(await put({ ...MINE, updatedAt: null })).toMatchObject({ status: 409, body: { characterization: { weeklyKm: 42, updatedAt: T1 } } });
    expect(stored()).toHaveLength(1);
    expect(stored()[0]).toMatchObject({ weekly_km: 42, recorded_by: 'coach@example.com' });
  });
  it('a row that is gone is not made again from an old form', async () => {
    mem.tables[TABLE] = [];
    expect(await put({ ...MINE, updatedAt: T0 })).toMatchObject({ status: 409, body: { characterization: null } });
    expect(stored()).toEqual([]);
  });
});

describe('nobody saved meanwhile', () => {
  it("stored, the coach's part kept, and the answer has the next version and no private field", async () => {
    const out = await put({ ...MINE, updatedAt: (await read()).updatedAt });
    expect(out.status).toBe(200);
    expect(stored()[0]).toMatchObject({ ...PRIVATE, available_days: [0, 6], weekly_km: 20 });
    expect(out.body).toEqual({ availableDays: [0, 6], weeklyKm: 20, limitations: null, answered: true, updatedAt: stored()[0].updated_at });
    expect(told).toEqual(['coach-1']);
    expect((await put({ ...MINE, weeklyKm: 25, updatedAt: out.body.updatedAt })).status).toBe(200);
  });
  it("an empty box keeps the coach's note, and says it", async () => {
    coachSaves();
    expect((await put({ ...MINE, limitations: ' ', updatedAt: T1 })).body.limitations).toBe('knee');
    expect((await put({ ...MINE, clearLimitations: true, updatedAt: stored()[0].updated_at })).body.limitations).toBeNull();
  });
  it('no row yet: GET says null, and the first save makes it with the trainee as recorder', async () => {
    mem.tables[TABLE] = [];
    const { updatedAt } = await read();
    expect(updatedAt).toBeNull();
    expect((await put({ ...MINE, updatedAt })).status).toBe(200);
    expect(stored()[0]).toMatchObject({ weekly_km: 20, recorded_by: 'trainee@example.com' });
  });
});

// The recorder of the form is not always who wrote the note: a screen may say who recorded the form, never who wrote the note.
it("a trainee changes the note on a form a coach recorded: the coach gets the new words, the recorder's name and the trainee's day", async () => {
  mem.tables.athletes.push({ id: 'coach-1', name: 'Coach Synthetic', email: 'coach@example.com' });
  coachSaves();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-05T22:30:00Z') }); // 6.12, 00:30 in Israel
  try {
    expect((await put({ ...MINE, limitations: 'left heel', updatedAt: T1 })).status).toBe(200);
    asCoach = true;
    const res = await planInputs.GET(new Request('http://localhost/api/academy/plan-inputs?athleteIds=t1'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.inputs.t1).toMatchObject({ limitation: 'left heel', recordedByName: 'Coach', answersUpdatedOn: '2026-12-06' });
    expect(JSON.stringify(body)).not.toContain('@');
  } finally { asCoach = false; vi.useRealTimers(); }
});

it('no version, as the app sends: saved over whatever is there, with the same answer as before', async () => {
  coachSaves();
  expect(await put(MINE)).toEqual({ status: 200, body: { availableDays: [0, 6], weeklyKm: 20, limitations: 'knee', answered: true } });
  expect(stored()[0]).toMatchObject({ ...PRIVATE, weekly_km: 20, limitations: 'knee' });
});
it('a version that is no time is a bad request', async () => {
  expect((await put({ ...MINE, updatedAt: 'yesterday' })).status).toBe(400);
  expect(stored()[0].weekly_km).toBeNull();
});
it('the row could not be asked for: GET gives no version, and never null, which means "no row"', async () => {
  delete (mem.tables as Record<string, unknown>)[TABLE];
  mem = createMemoryDb({ schema: { athletes: ['id', 'name', 'is_academy', 'academy_coach_id', 'coach_id'], academy_candidates: ['id', 'athlete_id'], athlete_activities: ['athlete_id', 'distance', 'start_time'] } });
  mem.tables.athletes = [{ id: 't1', name: 'Test Trainee', is_academy: true, academy_coach_id: null, coach_id: 'club' }];
  mem.tables.academy_candidates = [{ id: 'c1', athlete_id: 't1' }];
  expect(await read()).not.toHaveProperty('updatedAt');
});
