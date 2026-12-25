// A coach sends only the day of a race that staff wrote for the trainee. The race stays on the watch, nothing is
// written, and no door says "sent". The day plan's answer: academyDayPlanRoute.test.ts.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
const notify = vi.hoisted(() => vi.fn());
const staff = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: notify, notifyAthletes: vi.fn() }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: staff }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/plans/cache', async (orig) => ({ ...(await orig<object>()), revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { isStaff: true, name: 'coach', athleteId: 'coach' } }) }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({
  ...(await orig<object>()),
  academyTraineesNotYours: async () => [],
  requireTraineeAccess: async () => ({ denied: null, caller: { athleteId: 'coach' }, pair: { isAcademy: true, academyBandId: null, academyPaceOffsetSec: null } }),
}));

const { savePersonalWorkout } = await import('@/lib/plans/personal-week');
const { pushOwnWeek } = await import('@/lib/watch/own-week');
const { missingForAthletes } = await import('@/lib/watch/missing');
const { pushToAthletes } = await import('@/lib/plan-builder/server');
const { resendErrorText } = await import('@/lib/academy/week-status');
const { POST: resend } = await import('@/app/api/academy/dispatch/resend/route');
const { POST: pushWorkouts } = await import('@/app/api/garmin/push-workouts/route');

const FRI = dateOf(5);
const RACE = [`${FRI} מרוץ`];
let own = '';
const post = (body: unknown) => new Request('http://x', { method: 'POST', body: JSON.stringify(body) }) as never;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld();
  w.runner('a', { is_academy: true, group_id: null });
  own = w.plan('a', [5], 'אישי');
  const { planId } = await savePersonalWorkout(w.client as never, 'a', FRI, w.workout(0, 'מרוץ') as never);
  await pushOwnWeek('a', WEEK, { planId, date: FRI });
  expect(onAccount()).toEqual(RACE);
  notify.mockReset(); staff.mockReset();
});
afterEach(() => vi.useRealTimers());
const untouched = () => { expect(onAccount()).toEqual(RACE); expect(notify).not.toHaveBeenCalled(); expect(staff).not.toHaveBeenCalled(); };

it('"send again": 409 with the reason, and the words on the coach\'s screen say it', async () => {
  const res = await resend(post({ athleteId: 'a', weekStart: WEEK }));
  const body = await res.json();
  expect(res.status).toBe(409);
  expect(body).toMatchObject({ error: 'nothing-to-send', kept: 'race', message: expect.stringContaining('מרוץ') });
  expect(resendErrorText(body.error)).toBe(body.message);
  untouched();
});

it("the website's send of a trainee's week: not a success and not a delivery failure", async () => {
  const res = await pushWorkouts(post({ planId: own, weekStartDate: WEEK, athleteIds: ['a'], workouts: [w.workout(5, 'אישי')] }));
  expect(res.status).toBe(409);
  expect(await res.json()).toMatchObject({ error: expect.stringContaining('מרוץ') });
  untouched();
});

it("the plan builder's publish: skipped, never sent, and nothing to retry", async () => {
  await pushToAthletes(w.client as never, { id: 'v', plan_id: own, week_start: WEEK, athlete_id: 'a', state: 'published', body: { workouts: [w.workout(5, 'אישי')] } } as never, [w.tables.athletes[0]] as never);
  expect(w.tables.plan_push_status[0]).toMatchObject({ state: 'skipped', error_code: 'nothing_to_send', retry_at: null });
  untouched();
});

it("their coach's week makes the race's day a rest day: the race is still expected on the watch", async () => {
  w.tables.weekly_plans.find((p) => p.id === own)!.parsed_workouts = { workouts: [w.workout(4, 'אישי'), { ...w.workout(5, 'מנוחה'), steps: [] }] };
  w.tables.workout_deliveries.length = 0;
  const m = (await missingForAthletes([w.tables.athletes[0] as never], WEEK, dateOf(3), w.client as never)).get('a')!;
  expect(m.missing).toEqual([dateOf(4), FRI]);
});
