// The sends to many watches when a read fails: nobody gets another person's workout, nobody is "sent" what did not
// go, and a session is not "on no watch" because nobody could look. Synthetic people, no Garmin.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: true }) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/day-session/server', async (orig) => ({ ...(await orig<object>()), readFromToday: async () => ({ setup: true, sessions: [{ date: '2026-12-24' }] }) }));
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({ ok: true, user: { isStaff: true, isSuperUser: true, name: 'coach', athleteId: 'coach' } }),
  authError: () => new Response(null, { status: 401 }),
}));

const { POST } = await import('@/app/api/garmin/push-workouts/route');
const { pushWeekToAthlete, DAYS_NOT_READ_ERROR } = await import('@/lib/garmin/push-week');
const { removeFromOneWatch, startDaySessionSend, watchHolders, watchStatus } = await import('@/lib/day-session/watch');
const { previewWatchEffect } = await import('@/lib/groups/pack-move');
const { planWatchStatus } = await import('@/lib/plans/watch-status');
const { classifyDeliveryFailure } = await import('@/lib/garmin/delivery-failure');
const { classifyPushError } = await import('@/lib/plan-builder/push-status');

/** Reads of `table` whose columns match `cols` answer an error; writes, and other reads, go on. */
function fails(table: string, cols: RegExp) {
  const from = w.client.from.bind(w.client);
  const answer = { data: null, error: { code: '57014', message: 'JWT expired' } };
  w.client.from = ((t: string) => {
    const q = from(t) as never as Record<string, unknown>;
    if (t !== table) return q;
    const select = (q.select as (...a: unknown[]) => unknown).bind(q);
    q.select = (c: string, ...rest: unknown[]) => {
      const r = select(c, ...rest) as Record<string, unknown>;
      if (cols.test(c)) Object.assign(r, { then: (ok: (x: unknown) => unknown) => Promise.resolve(answer).then(ok), maybeSingle: async () => answer });
      return r;
    };
    return q;
  }) as never;
}

const runner = (id: string) => w.tables.athletes.find((a) => a.id === id) as never as { id: string; name: string };
const push = (id: string, planId: string, days: number[], o: Record<string, unknown> = {}) => pushWeekToAthlete({
  supabase: w.client as never, athlete: runner(id), plannedWorkouts: days.map((d) => w.workout(d, 'חדש')) as never, weekStartDate: WEEK, planId,
  paceTarget: false, notify: false, cleanDayOnce: true, ...o,
});
const refused = { status: 'failed', error: DAYS_NOT_READ_ERROR };
const session = () => ({ date: dateOf(4), title: 'x', steps: w.workout(4, 'x').steps }) as never;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); vi.spyOn(console, 'error').mockImplementation(() => {});
  w = watchWorld(); w.runner('a'); w.runner('b');
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('POST push-workouts', () => {
  const send = (planId: string, athleteIds: string[]) => POST(new Request('http://x', {
    method: 'POST', body: JSON.stringify({ planId, weekStartDate: WEEK, workouts: [w.workout(4, 'מועדון')], athleteIds }),
  }) as never);

  it("the plan not read: the club's week does not go to somebody outside the packs", async () => {
    w.runner('academy', { is_academy: true, group_id: null });
    const id = w.plan(null, [4], 'מועדון');
    const ok = await (await send(id, ['academy'])).json();
    expect(ok.results).toMatchObject([{ athleteId: 'academy', status: 'skipped' }]);
    fails('weekly_plans', /parsed_workouts, athlete_id, status/);
    const r = await send(id, ['a', 'academy']);
    expect(r.status).toBe(503);
    expect(onAccount()).toEqual([]);
  });

  it('the runners not read: an error, not a second try without who is approved', async () => {
    const id = w.plan(null, [4], 'מועדון');
    fails('athletes', /is_academy, group_id, status, approved/);
    expect((await send(id, ['a'])).status).toBe(500);
    expect(onAccount()).toEqual([]);
  });
});

describe('one runner in a batch', () => {
  it("their own week not read: the club's workout does not go beside their coach's", async () => {
    w.delivery('a', w.plan('a', [4], 'אישי'), 4);
    const club = w.plan(null, [4], 'מועדון');
    fails('weekly_plans', /week_start_date, parsed_workouts/);
    expect(await push('a', club, [4])).toMatchObject(refused);
    expect(onAccount()).toEqual([`${dateOf(4)} קודם`]);
  });

  it('whose plan it is not read: their coach\'s correction is not "sent" while the day was skipped', async () => {
    const own = w.plan('a', [4], 'אישי');
    w.delivery('a', own, 4);
    fails('weekly_plans', /^id, athlete_id$/);
    expect(await push('a', own, [4])).toMatchObject(refused);
    expect(onAccount()).toEqual([`${dateOf(4)} קודם`]);
  });

  it("the races written for them not read: their coach's week does not take the race's day", async () => {
    const race = w.plan('a', [4], 'מרוץ', {}, { manual: true, personalDays: [4] });
    const own = w.plan('a', [4], 'אישי');
    w.delivery('a', race, 4);
    fails('weekly_plans', /^id, athlete_id, parsed_workouts$/);
    expect(await push('a', own, [4])).toMatchObject(refused);
    expect(onAccount()).toEqual([`${dateOf(4)} קודם`]);
  });

  it.each([
    ['what was sent of this plan', /^id, garmin_workout_id, workout_date(, workout_key)?, status, error_message, created_at$/, null],
    ["the club's workout of the day", /^id, plan_id, workout_key, garmin_workout_id, workout_date, status, error_message$/, 'a'],
    ['a session taken out of the week', /^id, garmin_workout_id, status, error_message$/, null],
  ] as const)('%s not read: no second workout beside it', async (_n, cols, who) => {
    const id = w.plan(who, [4], 'x');
    w.delivery('a', who ? w.plan(null, [4], 'מועדון') : id, 4);
    fails('workout_deliveries', cols);
    expect(await push('a', id, [4], { removedKeys: ['day-5-part-1-single'] })).toMatchObject(refused);
    expect(onAccount()).toEqual([`${dateOf(4)} קודם`]);
  });

  it('says it can be tried again only while the watch is untouched', async () => {
    const id = w.plan(null, [4, 5], 'מועדון');
    w.delivery('a', id, 5);
    const from = w.client.from;
    fails('weekly_plans', /^id, athlete_id$/);
    expect(await push('a', id, [4, 5])).toMatchObject({ ...refused, notReadOnly: true });
    w.client.from = from;
    // The first day goes out, and the second day's earlier copy can't be read.
    let reads = 0;
    fails('workout_deliveries', { test: (c: string) => c.startsWith('id, garmin_workout_id, workout_date') && ++reads === 3 } as RegExp);
    const r = await push('a', id, [4, 5]);
    expect(r).toMatchObject(refused);
    expect(r).not.toHaveProperty('notReadOnly');
    expect(garmin.creates).toBe(1);
    w.client.from = from;
    // And the send after it leaves one workout a day.
    expect(await push('a', id, [4, 5])).toMatchObject({ status: 'success' });
    expect(onAccount()).toEqual([`${dateOf(4)} חדש`, `${dateOf(5)} חדש`]);
  });

  it("their coach's week: what was sent before is read first, so the club's workout stays while it can't be", async () => {
    w.delivery('a', w.plan(null, [4], 'מועדון'), 4);
    const own = w.plan('a', [4], 'אישי');
    fails('workout_deliveries', /^id, garmin_workout_id, workout_date(, workout_key)?, status, error_message, created_at$/);
    expect(await push('a', own, [4])).toMatchObject({ ...refused, notReadOnly: true });
    expect(onAccount()).toEqual([`${dateOf(4)} קודם`]);
  });

  it('is nobody else\'s failure, and nobody is told to connect Garmin again for it', async () => {
    const club = w.plan(null, [4], 'מועדון');
    expect(await push('b', club, [4])).toMatchObject({ status: 'success' });
    expect(classifyDeliveryFailure(DAYS_NOT_READ_ERROR)).toBe('ours');
    expect(classifyPushError(DAYS_NOT_READ_ERROR).state).toBe('failed');
  });
});

describe('a one-day session', () => {
  const dayRow = (id: string) => w.delivery(id, null, 4, { workout_key: `day:${dateOf(4)}` });

  it.each([
    ['the runners', 'athletes', /pace_profile/],
    ['who is approved', 'athletes', /approved, status, role, email/],
    ['whose watch is an iPhone', 'athlete_devices', /athlete_id/],
  ] as const)('%s not read: an error, not "no watch", and nothing is queued', async (_n, table, cols) => {
    w.runner('phone', { garmin_auth: null });
    fails(table, cols);
    await expect(startDaySessionSend(session(), ['a', 'phone'], null)).rejects.toThrow('runners-not-read');
    expect([w.tables.workout_deliveries, onAccount()]).toEqual([[], []]);
  });

  it('whose day it is not read: a failure, and the earlier copy stays on the watch', async () => {
    dayRow('a');
    fails('weekly_plans', /week_start_date, parsed_workouts/);
    const s = await startDaySessionSend(session(), ['a'], null);
    await s.work;
    expect(s.failed).toEqual(['a']);
    expect([onAccount(), garmin.creates]).toEqual([[`${dateOf(4)} קודם`], 0]);
  });

  it('who has it not read: not "nobody", not "removed", and not "never sent"', async () => {
    dayRow('a');
    const list = async () => (await (await import('@/app/api/day-session/route')).GET(new Request('http://x?list=1'))).json();
    expect(await watchHolders(dateOf(4))).toHaveLength(1);
    expect((await list()).watches).toEqual({ [dateOf(4)]: 1 });
    fails('workout_deliveries', /workout_key, created_at/);
    await expect(watchHolders(dateOf(4))).rejects.toThrow();
    await expect(removeFromOneWatch(dateOf(4), 'a')).rejects.toThrow();
    await expect(watchStatus(dateOf(4))).rejects.toThrow();
    expect((await list()).watches).toEqual({});
    expect(onAccount()).toHaveLength(1);
  });
});

it("a pack move: the runner's own days not read is \"could not check\", not a day that will be sent again", async () => {
  const long = w.workout(4, 'x'); long.steps[0].durationValue = 9000;
  const club = w.plan(null, [], '', {}, { group1: { workouts: [w.workout(4, 'x')] }, group2: { workouts: [long] }, group3: { workouts: [long] } });
  w.delivery('a', club, 4);
  const ask = () => previewWatchEffect(w.client as never, { athleteId: 'a', fromGroupId: 'g1', toGroupId: 'g2', fromDate: dateOf(3) });
  expect(await ask()).toMatchObject({ reason: 'resend', resendDays: [4] });
  fails('weekly_plans', /^id, athlete_id, week_start_date, parsed_workouts$/);
  expect(await ask()).toBeNull();
});

it.each([['weekly_plans', /parsed_workouts/], ['workout_deliveries', /workout_date/], ['athletes', /name/], ['athlete_devices', /athlete_id/]] as const)(
  "the planner's tracking with %s not read is an error, not a week sent to nobody", async (table, cols) => {
    w.runner('phone', { garmin_auth: null });
    const id = w.plan(null, [4], 'x');
    w.delivery('a', id, 4);
    fails(table, cols);
    await expect(planWatchStatus(id, WEEK)).rejects.toBeTruthy();
  });
