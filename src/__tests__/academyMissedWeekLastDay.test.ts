import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * "Light" or "repeat" after a missed week changes the days from tomorrow on. On the last day of that week there are none:
 * the plan stayed as it was, and the trainee was still told that it changed.
 */
const RUNNER = uid();
const COACH = uid();
const told: unknown[] = [];
vi.mock('@/lib/academy/pairing-server', async (orig) => ({
  ...(await orig<typeof import('@/lib/academy/pairing-server')>()),
  requireTraineeAccess: async () => ({ denied: null, caller: { athleteId: COACH, isStaff: true, isSuperUser: false }, pair: null }),
}));
vi.mock('@/lib/academy/loop-notify', () => ({ notifyPlanSaved: async () => {}, notifyMissedWeek: async (p: unknown) => { told.push(p); } }));
let answer: object = {};
vi.mock('@/lib/garmin/push-week', async (orig) => ({ ...(await orig<object>()), pushWeekToAthlete: async () => ({ status: 'success', ...answer }) }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/stream/server', () => ({ CHANNEL_TYPE: 'messaging', getStreamServerClient: () => { throw new Error('no Stream in tests'); } }));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables)
  .map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
/** What the save of a week answers instead of saving it. */
let saveAnswers: { code?: string; message: string } | null = null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

// Sunday 13.12 was missed; the week that changes is 20.12 to Saturday 26.12.
const MISSED = '2026-12-13';
const NEXT = '2026-12-20';
const plan = (week: string, name: string, days: number[]) => db.tables.weekly_plans.push({
  id: uid(), coach_id: COACH_ID, athlete_id: RUNNER, week_start_date: week, status: 'pushed', created_at: '2026-01-01T10:00:00Z',
  parsed_workouts: { workouts: days.map((d) => ({
    dayOfWeek: d, name: `${name} ${d}`, description: '', workoutKey: `k${d}`, distanceMinKm: 10, distanceMaxKm: 10,
    steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 10000, targetType: 'no_target' }],
  })) },
});
const on = (day: string) => vi.setSystemTime(new Date(`${day}T10:00:00Z`));
const send = async (option: string) => {
  const { POST } = await import('@/app/api/academy/missed-week/route');
  const res = await POST(new Request('http://x/api/academy/missed-week', { method: 'POST', body: JSON.stringify({ athleteId: RUNNER, weekStart: MISSED, option }) }));
  return { status: res.status, body: await res.json() };
};
const saved = () => JSON.stringify([db.tables.weekly_plans, db.tables.academy_coach_decisions]);

beforeAll(async () => { await import('@/app/api/academy/missed-week/route'); }, 120_000);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  told.length = 0; saveAnswers = null;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({ schema: SCHEMA, fail: (q) => (q.table === 'weekly_plans' && (q.op === 'update' || q.op === 'insert') ? saveAnswers : null), defaults: { weekly_plans: () => ({ id: uid(), created_at: new Date().toISOString() }), weekly_plan_versions: () => ({ id: uid() }), academy_coach_decisions: () => ({ id: uid() }) } });
  db.tables.athletes.push({ id: RUNNER, name: 'Only', group_id: null, coach_id: COACH_ID, status: 'active', approved: true, created_at: '2025-01-01T00:00:00Z', is_academy: true });
  db.tables.academy_tests.push({ id: uid(), athlete_id: RUNNER, test_date: '2026-01-01', protocol: '30min', duration_sec: 1800, distance_m: 7143, status: 'approved', excluded_reason: null });
  return () => { vi.useRealTimers(); };
});

describe.each(['light', 'repeat'])('"%s" after a missed week', (option) => {
  it.each([['the last day', '2026-12-26'], ['the week after', '2026-12-28']])('%s: nothing written, nobody told, and the answer says no days are left', async (_n, day) => {
    plan(MISSED, 'Old', [1, 6]); plan(NEXT, 'Own', [2, 6]);
    on(day);
    const before = saved();
    // `error` is the one word the installed app has its own sentence for.
    expect(await send(option)).toMatchObject({ status: 409, body: { error: 'nothing-to-build', reason: 'no-days-left' } });
    expect(saved()).toBe(before);
    expect(told).toEqual([]);
  });
  it('one day left with nothing on it in either week: nothing written, nobody told', async () => {
    plan(MISSED, 'Old', [1]); plan(NEXT, 'Own', [2]);
    on('2026-12-25');
    const before = saved();
    const r = await send(option);
    expect(r).toMatchObject({ status: 409, body: { error: 'nothing-to-build' } });
    expect(r.body).not.toHaveProperty('reason');
    expect(saved()).toBe(before);
    expect(told).toEqual([]);
  });
  it('one day left with a workout: changed, and told once', async () => {
    plan(MISSED, 'Old', [6]); plan(NEXT, 'Own', [2, 6]);
    on('2026-12-25');
    expect(await send(option)).toMatchObject({ status: 200, body: { ok: true, workouts: 2 } });
    expect(told).toMatchObject([{ athleteId: RUNNER, date: '2026-12-26' }]);
  });
  it('a day left as it is on the watch: the answer says which and why, and says nothing of it otherwise', async () => {
    plan(MISSED, 'Old', [6]); plan(NEXT, 'Own', [2, 6]);
    db.tables.athletes[0].garmin_auth = { t: 1 };
    on('2026-12-25');
    answer = { nothingSent: true, behind: true, ranUnclear: ['2026-12-26'] };
    expect(await send(option)).toMatchObject({ status: 200, body: { status: 'saved', oldStays: true, code: 'ran-unclear', days: ['2026-12-26'], message: expect.stringContaining('26.12') } });
    answer = {};
    const usual = await send(option);
    expect(usual).toMatchObject({ status: 200, body: { status: 'sent' } });
    for (const field of ['oldStays', 'code', 'days', 'message']) expect(usual.body).not.toHaveProperty(field);
  });
});

it('"repeat" of a week with no workouts does not empty next week', async () => {
  plan(NEXT, 'Own', [2, 6]);
  on('2026-12-21');
  const before = saved();
  expect(await send('repeat')).toMatchObject({ status: 409, body: { error: 'nothing-to-build' } });
  expect(saved()).toBe(before);
  expect(told).toEqual([]);
});

it('"as planned" on the last day is still written down, and tells nobody', async () => {
  plan(NEXT, 'Own', [2, 6]);
  on('2026-12-26');
  expect(await send('planned')).toMatchObject({ status: 200, body: { status: 'unchanged' } });
  expect(db.tables.academy_coach_decisions).toHaveLength(1);
  expect(told).toEqual([]);
});

describe('the save of the week fails', () => {
  const failing = async (answer: { code?: string; message: string }, own: boolean) => {
    plan(MISSED, 'Old', [6]); if (own) plan(NEXT, 'Own', [2, 6]);
    on('2026-12-25');
    saveAnswers = answer;
    return send('light');
  };
  it.each([
    ['the connection broke', { code: '', message: 'TypeError: fetch failed' }], ['a socket error', { code: 'EPIPE', message: 'x' }],
    ['a gateway spoke', { message: '<html>502</html>' }], ['the connection was lost inside the database', { code: '08006', message: 'x' }],
  ])('%s: it may be saved, so "nothing changed" is not said', async (_n, answer) => {
    for (const own of [true, false]) {
      const r = await failing(answer, own);
      expect(r.status).toBe(500);
      expect(r.body.code).toBeUndefined();
      expect(r.body.error).not.toBe('save-failed');
      db.tables.weekly_plans.length = 0;
    }
    expect(told).toEqual([]);
  });
  it.each(['57014', '23505', '42501', 'PGRST116'])('the database refused it (%s): nothing changed, and it is said', async (code) => {
    expect(await failing({ code, message: 'no' }, true)).toMatchObject({ status: 500, body: { code: 'save-failed' } });
  });
});
