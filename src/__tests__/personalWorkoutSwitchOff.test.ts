// `personal_race_workout` off: nobody writes a workout for one runner, and a week written by hand before stays as it is stored,
// on the watch (the week screen: boardStates169.test.ts). This file passes on the version before the pack repair as well.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { athleteId: 'staff', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: false } }) }));

const { POST } = await import('@/app/api/staff/personal-workout/route');
const { pushOwnWeek } = await import('@/lib/watch/own-week');
const { resendOwnDay } = await import('@/lib/watch/resend-day');
const A = '11111111-1111-4111-8111-111111111111';
const NOTE = '3:50 (4:00) ((4:10))';
const paced = (d: number, name: string) => { const x = w.workout(d, name); return { ...x, steps: [{ ...x.steps[0], targetPaceMinPerKm: 230, targetPaceMaxPerKm: 230, notes: NOTE, group3Pace: { min: 250, max: 250 } }] }; };
let sent: string[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); sent = [];
  w.runner(A, { group_id: 'g3', birth_date: '1980-01-01' });
  const real = FakeGarminClient.prototype.createWorkout;
  vi.spyOn(FakeGarminClient.prototype, 'createWorkout').mockImplementation(function (this: FakeGarminClient, x: { workoutName: string }) { sent.push(JSON.stringify(x)); return real.call(this, x); });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('404, and nothing is written or sent', async () => {
  w.plan(null, [4, 5], 'club');
  const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ athleteId: A, date: dateOf(5), workout: { name: 'race', steps: [{ durationType: 'open' }] } }) }));
  expect(res.status).toBe(404);
  expect(w.tables.weekly_plans).toHaveLength(1);
  expect(onAccount()).toEqual([]);
});

it('a week by hand from before: every day goes as it is stored', async () => {
  w.plan(null, [], '', { parsed_workouts: { workouts: [paced(4, 'club'), paced(5, 'club')] } });
  w.plan(A, [], '', { status: 'draft', parsed_workouts: { workouts: [paced(4, 'club'), { ...paced(5, 'race'), workoutKey: `personal-${dateOf(5)}` }], manual: true, personalDays: [5] } });
  expect(await pushOwnWeek(A, WEEK)).toMatchObject({ status: 'ok' });
  expect(onAccount()).toEqual([`${dateOf(4)} club`, `${dateOf(5)} race`]);
  expect(sent).toMatchSnapshot();
  sent = []; w.tables.workout_deliveries.length = 0;
  expect(await resendOwnDay(A, dateOf(4))).toMatchObject({ status: 'ok' });
  expect(sent).toMatchSnapshot();
});
