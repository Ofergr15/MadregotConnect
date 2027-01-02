// GET /api/coach/pack-runs: who may ask, and what is said of each run. Synthetic people only.
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import * as g from './helpers/graded-run';
vi.hoisted(() => { process.env.TZ = 'UTC'; });
vi.setConfig({ testTimeout: 60_000 });
vi.mock('@/lib/supabase/server', async () => (await import('./helpers/graded-run')).dbMock);
const who = vi.hoisted(() => ({ staff: true, on: true, scope: null as Set<string> | null }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  requireStaffCaller: async () => (who.staff
    ? { denied: null, caller: { athleteId: 'coach', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false } }
    : { denied: new Response('{}', { status: 403 }), caller: null }),
}));
vi.mock('@/lib/academy/staff-scope', async (orig) => ({ ...(await orig<object>()), staffAthleteScope: async () => who.scope }));
vi.mock('@/lib/features/server', async (orig) => {
  const real = await orig<typeof import('@/lib/features/server')>();
  return { ...real, isFeatureEnabled: async (...a: Parameters<typeof real.isFeatureEnabled>) => (a[0] === 'native_pack_vs_plan' ? who.on : real.isFeatureEnabled(...a)) };
});
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T09:00:00+02:00') }); });
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => { g.reset({ is_academy: false }); Object.assign(who, { staff: true, on: true, scope: null }); });

const TUE = '2026-12-29';
const { km, times, workout, ran, byStep, byKm, plan, run, watch, tables, ME, PACKS } = g;
const ask = async (q = `pack=${PACKS[0]}&date=${TUE}`) => {
  const { GET } = await import('@/app/api/coach/pack-runs/route');
  const res = await GET(new Request(`https://x.test/api/coach/pack-runs?${q}`));
  return { status: res.status, cache: res.headers.get('cache-control'), body: res.status === 200 ? await res.json() : null };
};
const reps = () => plan([workout(2, '3×1000', [km('warmup', 2, [330, 350]), times(3, km('interval', 1, [230, 236]), km('recovery', 0.4))])]);
const onWatch = watch(['WARMUP', 2000], ['INTERVAL', 1000, 233], ['RECOVERY', 400], [1, 3]);
const laps = () => byStep([ran(2, 338, 0, 'WARMUP'), ...[1, 2, 3].flatMap(() => [ran(1, 233, 1), ran(0.4, 410, 2, 'RECOVERY')])]);

it('a run the watch drove comes with its steps and laps, and nothing else about its runner', async () => {
  reps(); const id = run(`${TUE}T06:10`, laps(), { executed_workout: onWatch });
  const { status, cache, body } = await ask();
  expect(status).toBe(200);
  expect(cache).toBe('private, no-store');
  expect(body).toMatchObject({ date: TUE, pack: PACKS[0], runs: [{ athleteId: ME, activityId: id, workoutName: '3×1000', ownPlan: false }] });
  const [one] = body.runs;
  expect(one.laps.map((l: { wktStepIndex: number }) => l.wktStepIndex)).toEqual([0, 1, 2, 1, 2, 1, 2]);
  expect(one.steps.find((s: { index: number }) => s.index === 1)).toMatchObject({ type: 'interval', plannedRepeats: 3 });
  expect(one.paceSec).toBeGreaterThan(0);
  expect(JSON.stringify(body)).not.toMatch(/averageHR|notes|"name"/);
});

it('a run without the watch\'s marks is there, with no steps to conclude from', async () => {
  reps(); run(`${TUE}T06:10`, byKm([ran(2, 338), ran(4, 260)]));
  expect((await ask()).body.runs).toMatchObject([{ athleteId: ME, steps: [], laps: [] }]);
});

it('two runs that day: the one that was the workout', async () => {
  reps(); run(`${TUE}T18:00`, byKm([ran(14, 320)])); const id = run(`${TUE}T06:10`, laps(), { executed_workout: onWatch });
  expect((await ask()).body.runs.map((r: { activityId: string }) => r.activityId)).toEqual([id]);
});

it('only the pack that was asked for, and only who the caller may read; no lane is written', async () => {
  reps(); run(`${TUE}T06:10`, laps(), { executed_workout: onWatch });
  await g.sync();
  const before = JSON.stringify(tables().activity_plan_matches);
  expect((await ask(`pack=${PACKS[1]}&date=${TUE}`)).body.runs).toEqual([]);
  who.scope = new Set(['somebody-else']);
  expect((await ask()).body.runs).toEqual([]);
  who.scope = null;
  expect((await ask()).body.runs).toHaveLength(1);
  expect(JSON.stringify(tables().activity_plan_matches)).toBe(before);
});

it('a member gets 403, the switch off 404, a bad day or pack 400', async () => {
  who.staff = false; expect((await ask()).status).toBe(403);
  who.staff = true; who.on = false; expect((await ask()).status).toBe(404);
  who.on = true;
  expect((await ask(`pack=${PACKS[0]}&date=2026-13-40`)).status).toBe(400);
  expect((await ask(`pack=${PACKS[0]}`)).status).toBe(400);
  expect((await ask(`pack=a,b&date=${TUE}`)).status).toBe(400);
});
