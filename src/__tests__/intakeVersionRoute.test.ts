import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/** Two people on the same intake answers: a save says which answers it was filled over, and never replaces newer ones. */

let mem: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller: { email: 'coach@example.com', athleteId: 'staff-1', role: 'academy_manager', roles: ['academy_manager'], isStaff: true, isSuperUser: true } }),
}));
const { GET, PUT } = await import('@/app/api/academy/characterization/route');

const T0 = '2026-12-01T08:00:00.123456+00:00';
const TABLE = 'academy_characterizations';
const SCHEMA = {
  academy_candidates: ['id', 'athlete_id'],
  [TABLE]: ['id', 'candidate_id', 'goal_type', 'target_race', 'target_race_date', 'weekly_km', 'years_running', 'available_days', 'limitations', 'watch', 'pr_distance_m', 'pr_time_sec', 'fit', 'recorded_by', 'updated_at'],
};
const url = 'http://localhost/api/academy/characterization';
const put = async (body: object) => {
  const res = await PUT(new Request(url, { method: 'PUT', body: JSON.stringify({ candidateId: 'c1', ...body }) }));
  return { status: res.status, body: await res.json() };
};
const read = async () => (await (await GET(new Request(`${url}?candidateId=c1`))).json()).characterization;
const stored = () => mem.tables[TABLE];
/** The trainee's own answers, through their own door: only these columns and the time move. */
const traineeAnswers = () => Object.assign(stored()[0], { available_days: [1, 3, 5], weekly_km: 42, limitations: 'knee', updated_at: '2026-12-01T09:00:00+00:00' });

beforeEach(() => {
  mem = createMemoryDb({ schema: SCHEMA, unique: { [TABLE]: [['candidate_id']] } });
  mem.tables.academy_candidates = [{ id: 'c1', athlete_id: null }];
  mem.tables[TABLE] = [{ id: 'r1', candidate_id: 'c1', available_days: [0, 2], weekly_km: 30, limitations: null, watch: null, updated_at: T0 }];
});

describe('a save over answers that changed since', () => {
  it('is refused with the answers that stand, and nothing is written', async () => {
    const opened = await read();
    expect(opened.updatedAt).toBe(T0);
    traineeAnswers();
    const before = structuredClone(stored());
    const out = await put({ ...opened, watch: 'Garmin' });
    expect(out.status).toBe(409);
    expect(out.body).toMatchObject({ code: 'characterization_changed', characterization: { availableDays: [1, 3, 5], weeklyKm: 42, limitations: 'knee', updatedAt: '2026-12-01T09:00:00+00:00' } });
    expect(stored()).toEqual(before);
  });

  it('a first save is refused when somebody saved first', async () => {
    const out = await put({ updatedAt: null, weeklyKm: 10 });
    expect(out.status).toBe(409);
    expect(out.body.characterization.weeklyKm).toBe(30);
    expect(stored()).toHaveLength(1);
    expect(stored()[0].weekly_km).toBe(30);
  });

  it('answers that are gone by now are not made again from an old form', async () => {
    mem.tables[TABLE] = [];
    expect(await put({ updatedAt: T0, weeklyKm: 10 })).toMatchObject({ status: 409, body: { characterization: null } });
    expect(stored()).toEqual([]);
  });
});

describe('a save over the answers as they were read', () => {
  it('is stored, and its answer carries the version for the next one', async () => {
    const first = await put({ ...(await read()), watch: 'Garmin' });
    expect(first.status).toBe(200);
    expect(first.body.characterization.updatedAt).toBe(stored()[0].updated_at);
    const second = await put({ ...first.body.characterization, watch: 'Coros' });
    expect(second.status).toBe(200);
    expect(stored()[0].watch).toBe('Coros');
  });

  it('a save that lands late, after a newer one from the same form, is stopped', async () => {
    const opened = await read();
    const late = { ...opened, watch: 'Cor' };
    expect((await put({ ...opened, watch: 'Coros' })).status).toBe(200);
    expect(await put(late)).toMatchObject({ status: 409, body: { characterization: { watch: 'Coros' } } });
    expect(stored()[0].watch).toBe('Coros');
  });

  it('the first save of all makes the row', async () => {
    mem.tables[TABLE] = [];
    expect((await put({ updatedAt: null, weeklyKm: 10 })).status).toBe(200);
    expect(stored()).toHaveLength(1);
  });
});

it('a caller that says no version saves over whatever is there, as before (the app)', async () => {
  traineeAnswers();
  expect((await put({ weeklyKm: 20, availableDays: [6] })).status).toBe(200);
  expect(stored()[0]).toMatchObject({ weekly_km: 20, available_days: [6], limitations: null });
  mem.tables[TABLE] = [];
  expect((await put({ weeklyKm: 20 })).status).toBe(200);
  expect(stored()).toHaveLength(1);
});

it('a version that is no time is a bad request', async () => {
  expect((await put({ updatedAt: 'yesterday', weeklyKm: 20 })).status).toBe(400);
  expect(stored()[0].weekly_km).toBe(30);
});
