import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

/** Question 35 on a real send: the watch, the rows and the answer are the same with the switch off, on, and on with nothing working. */

let w: ReturnType<typeof watchWorld>;
let apple = false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/auth-session', () => ({ requireSession: async () => ({ ok: true, user: { isStaff: true, name: 'coach', athleteId: 'coach' } }), authError: () => new Response(null, { status: 401 }) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => apple }));
const diff = await import('@/lib/watch/plan-diff');
const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');
const { deliverWeek } = await import('@/lib/watch');
const { POST } = await import('@/app/api/garmin/push-workouts/route');

/** What the comparison reads and writes, answered here; everything else is the world's own. */
let written: Array<{ route: string; message: string }> = [];
let mode: 'off' | 'on' | 'broken' | 'hangs' = 'off';
const world = () => {
  const real = w.client as unknown as { from: (t: string) => unknown };
  const from = real.from.bind(real);
  real.from = (t: string) => {
    // `in`: the mark "their plan is written outside" asks for its own switch (lib/watch/monitor-only.ts), which is off here.
    const none: Record<string, unknown> = { eq: () => none, then: (ok: (v: unknown) => unknown) => ok({ data: [], error: null }) };
    if (t === 'feature_enablements') return { select: () => ({ in: () => none, eq: async () => ({ data: mode === 'off' ? [] : [{ feature: diff.WATCH_DIFF_FEATURE, scope_type: 'club', scope_id: '*', enabled: true }], error: null }) }) };
    if (t === 'client_events') return { insert: async (rows: typeof written) => { written.push(...rows); return { error: null }; } };
    const q = from(t) as { select: (c?: string) => unknown };
    if (t !== 'weekly_plans' || (mode !== 'broken' && mode !== 'hangs')) return q;
    const select = q.select.bind(q);
    q.select = (c?: string) => {
      if (c !== 'id, athlete_id, status, created_at, parsed_workouts') return select(c);
      if (mode === 'broken') throw new Error('down');
      return { eq: () => ({ or: () => new Promise(() => {}) }) };
    };
    return q;
  };
};
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  w = watchWorld(); apple = false; written = []; world(); w.runner('a');
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
const settle = () => new Promise((r) => setTimeout(r, 20));
const longer = (d: number) => ({ ...w.workout(d, 'חדש'), steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 7777, targetType: 'no_target' }] });

describe.each(['off', 'on', 'broken', 'hangs'] as const)('the switch: %s', (m) => {
  it('a send that is not what the plan says goes exactly as it was asked', async () => {
    mode = m;
    const id = w.plan(null, [0, 4, 5], 'מועדון');
    const r = await pushWeekToAthlete({
      supabase: w.client as never, athlete: { id: 'a', name: 'a', garmin_auth: { t: 1 } }, plannedWorkouts: [longer(0), longer(4), longer(5)] as never,
      weekStartDate: WEEK, planId: id, paceTarget: false, cleanDayOnce: true, from: 'own-week',
    });
    expect(r).toMatchObject({ status: 'success', sentDates: [dateOf(4), dateOf(5)] });
    expect(onAccount()).toEqual([`${dateOf(4)} חדש`, `${dateOf(5)} חדש`]);
    expect(garmin.creates).toBe(2);
    expect(w.tables.workout_deliveries.map((x) => x.status)).toEqual(['success', 'success']);
    await settle();
    // The day that passed was not going anywhere, so nothing is said about it.
    expect(written.map((x) => `${x.route} ${x.message.split(' ').slice(0, 2).join(' ')}`)).toEqual(m === 'on' ? ['own-week other_workout day=4', 'own-week other_workout day=5'] : []);
  });
});

it("the staff's send names itself, and the plan's own week leaves no line", async () => {
  mode = 'on';
  const id = w.plan('a', [4], 'אישי');
  const send = (workouts: unknown[]) => POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ planId: id, weekStartDate: WEEK, workouts, athleteIds: ['a'] }) }) as never);
  vi.spyOn(await import('@/lib/academy/pairing-server'), 'academyTraineesNotYours').mockResolvedValue([]);
  expect((await send([w.workout(4, 'אישי')])).status).toBe(200);
  await settle();
  expect(written).toEqual([]);
  expect((await send([longer(4)])).status).toBe(200);
  await settle();
  expect(written).toEqual([expect.objectContaining({ kind: 'watch_plan_diff', route: 'push-workouts', message: expect.stringMatching(/^other_workout day=4 ahead=1 plan=same row=\w+$/) })]);
});

it('a send to the iPhone is looked at too', async () => {
  mode = 'on'; apple = true;
  const id = w.plan(null, [4], 'מועדון');
  await deliverWeek('apple', { supabase: w.client as never, athlete: { id: 'a', name: 'a' }, plannedWorkouts: [longer(4)] as never, weekStartDate: WEEK, planId: id, paceTarget: false, notify: false, from: 'own-day' });
  await settle();
  expect(written.map((x) => x.route)).toEqual(['own-day']);
});
