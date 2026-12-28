// Item 142: a club week that goes to many watches does not say "it is on your watch" while the owner's approval is needed: its own message,
// once approved, does. The workouts go all the same. The real senders over a Garmin and a database in memory; made-up people.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
let gate: () => Promise<boolean | null> = async () => true;
vi.mock('@/lib/notifications/send-approval-switch', () => ({ readApprovalSwitch: () => gate() }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => ({})), notifyAthletes: vi.fn(async () => []) }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn(async () => {}) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), academyTraineesNotYours: async () => [] }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { athleteId: 'coach', name: 'coach', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false } }) }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => true }));
vi.mock('@/lib/watch', async (orig) => ({ ...(await orig<object>()), appleCandidates: async () => new Set(['c']) }));
vi.mock('@/lib/watch/require-device', () => ({ requireDevice: async () => ({ ok: true, device: { deviceId: 'd', athleteId: 'c' }, supabase: w.client }), deviceAuthError: () => new Response(null, { status: 401 }) }));

const { POST: route } = await import('@/app/api/garmin/push-workouts/route');
const { POST: ack } = await import('@/app/api/device/deliveries/ack/route');
const { pendingWorkouts } = await import('@/lib/watch/pending');
const { retryPush, runScheduledPlanPublishes } = await import('@/lib/plan-builder/server');
const { notifyAthlete } = await import('@/lib/push');
const A = await import('@/lib/notifications/send-approval');

const said = () => vi.mocked(notifyAthlete).mock.calls.map(([n]) => `${n.athleteId} ${n.kind}`).sort();
const FRI = `${dateOf(5)} טמפו`;
let plan = '';
const send = async (athleteIds: string[], o: object = {}, planId = plan) => {
  const r = await route(new Request('http://x/api/garmin/push-workouts', { method: 'POST', body: JSON.stringify({ planId, weekStartDate: WEEK, notifyLines: {}, wholeWeek: true, batches: [{ workouts: [w.workout(5, 'טמפו')], athleteIds }], ...o }) }) as never);
  return { status: r.status, results: ((await r.json()).results as Array<{ athleteId: string; status: string }>).map((x) => `${x.athleteId} ${x.status}`).sort() };
};
const onTheWatch = () => ack(new Request('http://x/api/device/deliveries/ack', { method: 'POST', body: JSON.stringify({ scheduled: w.tables.workout_deliveries.filter((r) => r.provider === 'apple').map((r) => r.id) }) }));
const due = (...ids: string[]) => ids.forEach((athlete_id) => w.tables.plan_push_status.push({ athlete_id, version_id: 'v', state: 'backoff', error_code: null, error: null, attempts: 1, retry_at: new Date(NOW.getTime() - 1000).toISOString(), updated_at: NOW.toISOString() }));
const tells = () => w.tables.feature_enablements.push({ feature: 'saturday_plan_push', scope_type: 'club', scope_id: '*', enabled: true });
const recorded = () => w.tables.scheduled_notifications.filter((r) => r.kind === 'plan_told').map((r) => r.audience_id).sort();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(notifyAthlete).mockClear(); A.resetSendApprovalMemo(); gate = async () => true;
  w = watchWorld(); w.runner('a'); w.runner('b'); w.runner('c', { garmin_auth: null });
  plan = w.plan(null, [5], 'טמפו');
  w.tables.weekly_plan_versions.push({ id: 'v', plan_id: plan, state: 'published', week_start: WEEK, athlete_id: null, version: 1, body: { workouts: [w.workout(5, 'טמפו')] }, created_at: '2026-12-20T00:00:00Z', published_at: '2026-12-20T00:00:00Z' });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

/** The same on the commit before this one: with the switch off nothing may differ. */
describe('the switch off', () => {
  beforeEach(() => { gate = async () => false; });
  it('a send to the packs: each hears of it, on an Apple Watch twice, and the rows are as before', async () => {
    expect(await send(['a', 'b', 'c'])).toEqual({ status: 200, results: ['a success', 'b success', 'c success'] });
    expect(said()).toEqual(['a plan_pushed', 'b plan_pushed', 'c plan_pushed']);
    expect(w.tables.workout_deliveries.find((r) => r.provider === 'apple')!.workout_data).not.toHaveProperty('unsaid');
    await onTheWatch();
    expect(said()).toEqual(['a plan_pushed', 'b plan_pushed', 'c plan_pushed', 'c plan_pushed']);
  });
  it('the clock, a press for everybody, a press for one', async () => {
    due('a', 'b'); await runScheduledPlanPublishes(w.client, NOW);
    expect(said()).toEqual(['a plan_pushed', 'b plan_pushed']);
    await retryPush(w.client, 'v', ['a', 'b']); await retryPush(w.client, 'v', ['a']);
    expect(said()).toEqual(['a plan_pushed', 'a plan_pushed', 'a plan_pushed', 'b plan_pushed', 'b plan_pushed']);
  });
  it('with saturday_plan_push on: they are recorded as told', async () => {
    tells(); await send(['a', 'b', 'c']); await onTheWatch();
    expect(recorded()).toEqual(['a', 'b', 'c']);
  });
});

describe('the switch on: the workouts go, and nothing is said of them', () => {
  it.each([['off', false], ['on', true]])('a send to the packs, saturday_plan_push %s: on every watch, also after the phone confirmed, and nobody is recorded as told', async (_n, on) => {
    if (on) tells();
    expect(await send(['a', 'b', 'c'])).toEqual({ status: 200, results: ['a success', 'b success', 'c success'] });
    expect(onAccount()).toEqual([FRI, FRI]);
    const { workouts } = await pendingWorkouts(w.client, 'c', NOW);
    expect(workouts).toHaveLength(1);
    expect(workouts[0].workout).not.toHaveProperty('unsaid');
    expect((await onTheWatch()).status).toBe(200);
    expect(w.tables.workout_deliveries.map((r) => r.status)).toEqual(['success', 'success', 'success']);
    expect([said(), recorded()]).toEqual([[], []]);
  });
  it('the week setup’s send that publishes, with one runner in it, is still the club’s', async () => {
    await send(['a'], { notifyLines: undefined });
    expect([onAccount(), said()]).toEqual([[FRI], []]);
  });
  it('the clock’s next try, also of one runner; a press for everybody who is left', async () => {
    due('a'); await runScheduledPlanPublishes(w.client, NOW);
    expect([onAccount(), said()]).toEqual([[FRI], []]);
    due('b'); await retryPush(w.client, 'v', null);
    expect([onAccount(), said()]).toEqual([[FRI, FRI], []]);
  });
  it('one named runner hears of it, by every door; on an Apple Watch too', async () => {
    await send(['a']); await retryPush(w.client, 'v', ['b']); await send(['c']); await onTheWatch();
    expect(said()).toEqual(['a plan_pushed', 'b plan_pushed', 'c plan_pushed', 'c plan_pushed']);
  });
  it('a trainee’s own week: as before', async () => {
    w.tables.athletes[0].is_academy = true;
    const own = w.plan('a', [5], 'טמפו');
    await send(['a'], {}, own);
    expect(said()).toEqual(['a plan_pushed']);
  });
});

describe('the switch is not read', () => {
  it.each([['an error', async () => null], ['no answer at all', () => new Promise<null>(() => {})]])('%s, nothing known from before: the workouts go, within seconds, and nothing is said', async (_n, read) => {
    gate = read;
    const began = performance.now();
    expect((await send(['a', 'b'])).results).toEqual(['a success', 'b success']);
    expect(performance.now() - began).toBeLessThan(4_000);
    expect([onAccount(), said()]).toEqual([[FRI, FRI], []]);
  });
  it.each([['off', false, 2], ['on', true, 0]])('it hangs, and the last answer was %s: by that', async (_n, was, n) => {
    gate = async () => was; await A.sendApprovalOn();
    vi.setSystemTime(NOW.getTime() + 6_000); gate = () => new Promise(() => {});
    await send(['a', 'b']);
    expect([onAccount().length, said().length]).toEqual([2, n]);
  });
});

describe('what is remembered of the switch, when it does not answer', () => {
  it.each([
    ['off, 6 seconds ago', false, 6, false], ['off, over a minute ago', false, 61, true], ['on, an hour ago', true, 3600, true],
  ])('%s', async (_n, was, sec, waits) => {
    for (const read of [() => new Promise<null>(() => {}), async () => null]) {
      A.resetSendApprovalMemo(); vi.setSystemTime(NOW); gate = async () => was; await A.sendApprovalOn();
      vi.setSystemTime(NOW.getTime() + sec * 1000); gate = read;
      expect(await A.watchMessageHeld()).toBe(waits);
    }
  });
  it('reads that keep failing do not keep an old "off" alive', async () => {
    gate = async () => false; await A.sendApprovalOn(); gate = async () => null;
    const at = async (sec: number) => { vi.setSystemTime(NOW.getTime() + sec * 1000); return A.watchMessageHeld(); };
    expect([await at(20), await at(40), await at(59), await at(66)]).toEqual([false, false, false, true]);
  });
});
