// Staff write one race workout for an academy trainee (lib/plans/personal-week.ts): only that day goes
// to the watch, not the club's week it is stored in, and the coach's later sends leave the day alone.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
const notify = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: notify, notifyAthletes: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));

const { savePersonalWorkout } = await import('@/lib/plans/personal-week');
const { pushOwnWeek } = await import('@/lib/watch/own-week');
const { resendOwnDay } = await import('@/lib/watch/resend-day');
const { missingForAthletes } = await import('@/lib/watch/missing');
const { sendWaitingAfterReconnect } = await import('@/lib/watch/reconnect');
const { pushWeekToAthlete, DAYS_NOT_READ_ERROR } = await import('@/lib/garmin/push-week');

const FRI = dateOf(5);
/** What POST /api/staff/personal-workout does. */
const race = async (name = 'מרוץ') => {
  const { planId, weekStartDate } = await savePersonalWorkout(w.client as never, 'a', FRI, { ...w.workout(0, name), workoutKey: `personal-${FRI}` } as never);
  return pushOwnWeek('a', weekStartDate, { planId, date: FRI });
};
const coachSends = (planId: string, days: number[]) => pushWeekToAthlete({
  supabase: w.client as never, athlete: { id: 'a', name: 'a', garmin_auth: { t: 1 } }, plannedWorkouts: days.map((d) => w.workout(d, 'אישי')) as never,
  weekStartDate: WEEK, planId, paceTarget: false, cleanDayOnce: true,
});
const missing = async () => (await missingForAthletes([w.tables.athletes[0] as never], WEEK, dateOf(3), w.client as never)).get('a')!.missing;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); notify.mockClear();
  w.plan(null, [3, 4, 5, 6], 'מועדון');
});
afterEach(() => vi.useRealTimers());

describe.each([['academy only', null], ['academy and a club pack', 'g1']])('a trainee: %s', (_n, group_id) => {
  beforeEach(() => { w.runner('a', { is_academy: true, group_id }); });

  it("the race goes, and the rest of the club's week does not; the coach's workout of that day makes room", async () => {
    await coachSends(w.plan('a', [4, 5], 'אישי'), [4, 5]);
    expect(await race()).toMatchObject({ status: 'ok' });
    expect(onAccount()).toEqual([`${dateOf(4)} אישי`, `${FRI} מרוץ`]);
    expect(await missing()).toEqual([]);
  });

  it("the coach's later sends keep the race on its day, and say nothing about that day", async () => {
    const own = w.plan('a', [4, 5], 'אישי');
    await race();
    expect(await coachSends(own, [4, 5])).toMatchObject({ status: 'success' });
    expect(onAccount()).toEqual([`${dateOf(4)} אישי`, `${FRI} מרוץ`]);
    notify.mockClear();
    expect(await coachSends(own, [5])).toMatchObject({ nothingSent: true });
    expect(notify).not.toHaveBeenCalled();
    expect(onAccount()).toEqual([`${dateOf(4)} אישי`, `${FRI} מרוץ`]);
  });

  it('their own send, and that day sent again, keep the race too', async () => {
    w.plan('a', [4, 5], 'אישי');
    await race();
    await pushOwnWeek('a', WEEK);
    expect(onAccount()).toEqual([`${dateOf(4)} אישי`, `${FRI} מרוץ`]);
    expect(await resendOwnDay('a', FRI)).toMatchObject({ status: 'ok', sent: 1 });
    expect(onAccount()).toEqual([`${dateOf(4)} אישי`, `${FRI} מרוץ`]);
  });

  it('the race cannot be sent: the other days go all the same, and the answer is a failure', async () => {
    w.plan('a', [4, 5], 'אישי');
    w.tables.athletes[0].garmin_auth = null;
    await race();
    w.tables.athletes[0].garmin_auth = { t: 1 };
    const real = FakeGarminClient.prototype.createWorkout;
    const spy = vi.spyOn(FakeGarminClient.prototype, 'createWorkout').mockImplementation(function (this: FakeGarminClient, x: { workoutName: string }) {
      return x.workoutName === 'מרוץ' ? Promise.reject(new Error('400 bad workout')) : real.call(this, x);
    });
    expect(await pushOwnWeek('a', WEEK)).toEqual({ status: 'failed', error: '400 bad workout' });
    spy.mockRestore();
    expect(onAccount()).toEqual([`${dateOf(4)} אישי`]); // not the coach's ordinary workout on the day of the race
    expect(await missing()).toEqual([FRI]);
    expect(await pushOwnWeek('a', WEEK)).toMatchObject({ status: 'ok' });
    expect(onAccount()).toEqual([`${dateOf(4)} אישי`, `${FRI} מרוץ`]);
  });

  it('no watch then: a reconnect sends the race and their own week', async () => {
    w.plan('a', [4, 5], 'אישי');
    w.tables.athletes[0].garmin_auth = null;
    await race();
    expect(await missing()).toEqual([dateOf(4), FRI]);
    w.tables.athletes[0].garmin_auth = { t: 1 };
    expect(await sendWaitingAfterReconnect('a')).toBe(2);
    expect(onAccount()).toEqual([`${dateOf(4)} אישי`, `${FRI} מרוץ`]);
  });
});

it("an academy-only trainee with no week of their own: a reconnect sends the race, not the club's days", async () => {
  w.runner('a', { is_academy: true, group_id: null });
  await race();
  garmin.account.clear(); w.tables.workout_deliveries.length = 0;
  await sendWaitingAfterReconnect('a');
  expect(onAccount()).toEqual([`${FRI} מרוץ`]);
});

it("a club runner's race week goes whole, as before", async () => {
  w.runner('a');
  await race();
  expect(onAccount()).toEqual([`${dateOf(3)} מועדון`, `${dateOf(4)} מועדון`, `${FRI} מרוץ`, `${dateOf(6)} מועדון`]);
});

/** Every read of `columns` from `table` fails from here on. */
const readFails = (table: string, columns: string) => {
  const from = w.client.from.bind(w.client);
  w.client.from = ((t: string) => {
    const q = from(t);
    if (t !== table) return q;
    const select = q.select.bind(q);
    q.select = ((c: string) => {
      if (c !== columns) return select(c);
      const down: unknown = new Proxy({}, { get: (_o, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }).then(ok) : () => down) });
      return down;
    }) as never;
    return q;
  }) as never;
};

it.each([
  ['whose week it is', 'weekly_plans', 'id, athlete_id'],
  ['their race weeks', 'weekly_plans', 'id, athlete_id, parsed_workouts'],
  ['what is on the watch', 'workout_deliveries', 'plan_id, workout_date, status'],
])("%s was not read: the coach's send fails, and the race stays on the watch", async (_n, table, columns) => {
  w.runner('a', { is_academy: true, group_id: null });
  const own = w.plan('a', [4, 5], 'אישי');
  await race();
  const before = onAccount();
  readFails(table, columns);
  expect(await coachSends(own, [4, 5])).toMatchObject({ status: 'failed', error: DAYS_NOT_READ_ERROR });
  expect(onAccount()).toEqual(before);
});
