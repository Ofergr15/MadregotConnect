// The real watch send records its runner as told of the week (lib/plan-builder/week-told.ts), and is
// silent for a coming week they were told of already. Switch saturday_plan_push; off = as before.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => ({})), notifyAthletes: vi.fn(async () => []) }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn(async () => {}) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { athleteId: 'coach', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false } }) }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => true }));
vi.mock('@/lib/watch/require-device', () => ({ requireDevice: async () => ({ ok: true, device: { deviceId: 'd', athleteId: 'r' }, supabase: w.client }), deviceAuthError: () => new Response(null, { status: 401 }) }));
const { POST: pushRoute } = await import('@/app/api/garmin/push-workouts/route');
const { POST: ack } = await import('@/app/api/device/deliveries/ack/route');
const { markPackSend } = await import('@/lib/garmin/pack-send');
const { deliverWeek } = await import('@/lib/watch');
const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');
const { notifyAthlete } = await import('@/lib/push');
const { claimTold } = await import('@/lib/plan-builder/week-told');

const NEXT = '2026-12-27';
const send = () => pushWeekToAthlete({ supabase: w.client, athlete: w.tables.athletes[0], plannedWorkouts: [w.workout(2, 'טמפו')], weekStartDate: NEXT, planId: 'p' } as never);
const flag = () => w.tables.feature_enablements.push({ feature: 'saturday_plan_push', scope_type: 'club', scope_id: '*', enabled: true });

describe('the watch push is one of the doors that tell', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T09:00:00Z') }); vi.mocked(notifyAthlete).mockClear(); w = watchWorld(); w.runner('r'); });
  it('sends its message and records the runner, so no other door tells them', async () => {
    flag();
    expect((await send()).status).toBe('success');
    expect(notifyAthlete).toHaveBeenCalledTimes(1);
    expect(await claimTold(w.client, NEXT, 'club', ['r'], 'saturday')).toEqual([]);
  });
  it('told already: the workout is on the watch, and nothing more is said', async () => {
    flag();
    await claimTold(w.client, NEXT, 'club', ['r'], 'publish');
    expect((await send()).status).toBe('success');
    expect(onAccount()).toEqual(['2026-12-29 טמפו']);
    expect(notifyAthlete).not.toHaveBeenCalled();
  });
  it('switch off: its message as before, nothing recorded', async () => {
    await send();
    expect(notifyAthlete).toHaveBeenCalledTimes(1);
    expect(w.tables.scheduled_notifications).toEqual([]);
  });
});

describe('a send with no plan of the week says nothing about the week', () => {
  const told = async () => (await claimTold(w.client, NEXT, 'club', ['r'], 'saturday'))!.length === 0;
  const apple = (planId: string | null, dow: number, o: object = {}) => deliverWeek('apple', { supabase: w.client, athlete: w.tables.athletes[0], plannedWorkouts: [w.workout(dow, 'טמפו')], weekStartDate: NEXT, planId, paceTarget: false, ...o } as never);
  const onTheWatch = () => ack(new Request('http://x/api/device/deliveries/ack', { method: 'POST', body: JSON.stringify({ scheduled: w.tables.workout_deliveries.map((r) => r.id) }) }));
  const pack = () => pushRoute(markPackSend(new Request('http://x/api/garmin/push-workouts', { method: 'POST', body: JSON.stringify({ workouts: [w.workout(2, 'טמפו')], athleteIds: ['r'], weekStartDate: NEXT }) }), 'pack:one:2026-12-29') as never);
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T09:00:00Z') }); vi.mocked(notifyAthlete).mockClear(); w = watchWorld(); w.runner('r'); flag(); });

  it('a library workout to a pack: its own message goes, and the week\'s is still to come', async () => {
    expect((await (await pack()).json()).results).toMatchObject([{ status: 'success' }]);
    expect(notifyAthlete).toHaveBeenCalledTimes(1);
    expect(await told()).toBe(false);
  });
  it('told of the week already: a pack\'s workout is news of its own', async () => {
    await claimTold(w.client, NEXT, 'club', ['r'], 'publish');
    await pack();
    expect(notifyAthlete).toHaveBeenCalledTimes(1);
  });
  it('the same on an Apple Watch, when it is queued and when it is on the watch', async () => {
    expect(await apple(null, 2, { deliveryKey: 'pack:one:2026-12-29' })).toMatchObject({ status: 'success' });
    expect((await onTheWatch()).status).toBe(200);
    expect(notifyAthlete).toHaveBeenCalledTimes(2);
    expect(await told()).toBe(false);
  });
  it('a one-day session on an Apple Watch: "on your watch" goes, and the week\'s is still to come', async () => {
    await apple(null, 2, { notify: false });
    await onTheWatch();
    expect(notifyAthlete).toHaveBeenCalledTimes(1);
    expect(await told()).toBe(false);
  });
  it('the runner\'s own send of the week on an Apple Watch does tell of it, also beside a one-day session', async () => {
    const week = w.plan(null, [3], 'club'); w.tables.weekly_plans.find((p) => p.id === week)!.week_start_date = NEXT;
    await apple(null, 2, { notify: false }); await apple(week, 3, { notify: false });
    await onTheWatch();
    expect(notifyAthlete).toHaveBeenCalledTimes(1);
    expect(await told()).toBe(true);
  });
});
