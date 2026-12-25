// One workout written for a runner in a week whose club plan is still a draft: only that day is theirs, on the watch and
// in the plan. The club's days join it when the club's week is published. Real save, real send, a fake Garmin account.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));

const { savePersonalWorkout } = await import('@/lib/plans/personal-week');
const { loadOwnWeek, pushOwnWeek } = await import('@/lib/watch/own-week');
const { resendOwnDay } = await import('@/lib/watch/resend-day');
const { missingForAthletes } = await import('@/lib/watch/missing');
const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');
const { givenPlans, plansForRunner, givenPlansOfMany } = await import('@/lib/plans/given-plan');

const FRI = dateOf(5);
const A = '11111111-1111-4111-8111-111111111111';
const club = () => w.tables.weekly_plans.find((p) => !p.athlete_id)!;
const mine = () => w.tables.weekly_plans.find((p) => p.athlete_id === A)!;
const days = (blob: any) => blob.workouts.map((x: any) => `${x.dayOfWeek} ${x.name}`).sort();
const save = (date = FRI, name = 'מרוץ') => savePersonalWorkout(w.client as never, A, date, { ...w.workout(0, name), workoutKey: `personal-${date}` } as never);
/** What POST /api/staff/personal-workout does. */
const race = async () => { const { planId } = await save(); return pushOwnWeek(A, WEEK, { planId, date: FRI }); };
/** A week stored before this fix: the draft's days are in it. */
const stored = (blob: object = { personalDays: [5] }, key = `personal-${FRI}`) =>
  w.plan(A, [], '', { status: 'draft' }, { workouts: [w.workout(3, 'טיוטה'), w.workout(4, 'טיוטה'), { ...w.workout(5, 'מרוץ'), workoutKey: key }], manual: true, ...blob });
const publish = (name = 'מועדון') => Object.assign(club(), { status: 'pushed', parsed_workouts: { workouts: [3, 4, 5, 6].map((d) => w.workout(d, name)) } });
const whole = [`${dateOf(3)} מועדון`, `${dateOf(4)} מועדון`, `${FRI} מרוץ`, `${dateOf(6)} מועדון`];
const seen = async () => (await plansForRunner(w.client as never, [mine()] as never, A) as any[]).map((p) => days(p.parsed_workouts));
const due = async () => (await missingForAthletes([{ ...w.tables.athletes[0], garmin_auth: null } as never], WEEK, dateOf(3), w.client as never)).get(A)!.expected;
/** Every read of the club's rows fails from here on; the runner's own are read. */
const clubFails = () => {
  const from = w.client.from.bind(w.client);
  w.client.from = ((t: string) => {
    const q = from(t); const is = q.is.bind(q);
    const down: unknown = new Proxy({}, { get: (_o, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'timeout' } }).then(ok) : () => down) });
    if (t === 'weekly_plans') q.is = ((...a: [string, unknown]) => (a[0] === 'athlete_id' ? down : is(...a))) as never;
    return q;
  }) as never;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); w.runner(A);
  w.plan(null, [3, 4, 5, 6], 'טיוטה', { status: 'draft' });
});
afterEach(() => vi.useRealTimers());

describe('the club\'s week is a draft', () => {
  it('only the hand-written day is stored, sent, shown and due', async () => {
    expect(await race()).toMatchObject({ status: 'ok' });
    expect(onAccount()).toEqual([`${FRI} מרוץ`]);
    expect(days(mine().parsed_workouts)).toEqual(['5 מרוץ']);
    expect(await seen()).toEqual([['5 מרוץ']]);
    expect(await due()).toEqual([FRI]);
  });
  it('a second workout joins the first, and still none of the draft', async () => {
    await save(dateOf(4), 'קצר'); await race();
    expect(days(mine().parsed_workouts)).toEqual(['4 קצר', '5 מרוץ']);
    await pushOwnWeek(A, WEEK);
    expect(onAccount()).toEqual([`${dateOf(4)} קצר`, `${FRI} מרוץ`]);
  });
  it.each([['names its days', undefined], ['does not name them', {}]])('a week already stored with the draft in it (%s)', async (_n, blob) => {
    stored(blob);
    expect(await pushOwnWeek(A, WEEK)).toMatchObject({ status: 'ok' });
    expect(onAccount()).toEqual([`${FRI} מרוץ`]);
    expect(await resendOwnDay(A, dateOf(4))).toEqual({ status: 'no-workout' });
    expect(await seen()).toEqual([['5 מרוץ']]);
    expect(await due()).toEqual([FRI]);
  });
  it('a stored week that names nothing: the draft\'s own days are not taken for the runner\'s when another is written', async () => {
    stored({});
    await save(dateOf(6), 'ארוך');
    expect(days(mine().parsed_workouts)).toEqual(['5 מרוץ', '6 ארוך']);
  });
  it('a week that was taken back is no longer in it either', async () => {
    publish(); await save();
    Object.assign(club(), { status: 'draft' });
    w.tables.weekly_plan_versions.push({ id: 'v', plan_id: club().id, state: 'unpublished', week_start: WEEK, athlete_id: null, published_at: '2026-12-20T00:00:00Z', source: { takenBackAt: '2026-12-21T00:00:00Z' } });
    expect(await seen()).toEqual([['5 מרוץ']]);
  });
});

describe('an old week that does not name its days, over a club week that is not published', () => {
  const old = (days: Array<[number, string]>) => w.plan(A, [], '', { status: 'draft' }, { workouts: days.map(([d, name]) => w.workout(d, name)), manual: true });
  it('written by the SQL, with no key of this screen: the day that is no club row\'s stays, the draft\'s go', async () => {
    old([[3, 'טיוטה'], [4, 'טיוטה'], [5, 'מרוץ']]);
    expect(await seen()).toEqual([['5 מרוץ']]);
    expect(await pushOwnWeek(A, WEEK)).toMatchObject({ status: 'ok' });
    expect(onAccount()).toEqual([`${FRI} מרוץ`]);
  });
  it('a day of any stored club row is the club\'s, not only of the newest', async () => {
    w.plan(null, [4], 'ישנה', { status: 'draft', created_at: '2026-12-18T00:00:00Z' });
    old([[3, 'טיוטה'], [4, 'ישנה'], [5, 'מרוץ']]);
    expect(await seen()).toEqual([['5 מרוץ']]);
  });
  it('nothing in it is surely theirs: not known, never an empty week', async () => {
    old([[3, 'טיוטה'], [4, 'טיוטה']]);
    await expect(seen()).rejects.toThrow('could not be read');
    expect(await pushOwnWeek(A, WEEK)).toEqual({ status: 'failed', error: 'plan-not-read' });
    expect(await resendOwnDay(A, dateOf(3))).toEqual({ status: 'failed', error: 'plan-not-read' });
    Object.assign(w.tables.athletes[0], { is_academy: true, group_id: null }); // nobody whose week is only their own either
    expect(await pushOwnWeek(A, WEEK)).toEqual({ status: 'failed', error: 'plan-not-read' });
    expect(garmin.creates).toBe(0);
  });
  it('one such week does not take a list of many people down: it is left out, and not known for its runner', async () => {
    old([[3, 'טיוטה']]);
    const other = w.plan('b', [2], 'אישי');
    const rows = w.tables.weekly_plans.filter((p) => p.athlete_id) as never;
    expect((await givenPlans(w.client as never, rows) as any[]).map((p) => p.id)).toEqual([other]);
    expect([...(await givenPlansOfMany(w.client as never, rows)).notRead]).toEqual([`${A}|${WEEK}`]);
  });
});

describe('published later', () => {
  it.each([['written over the draft', () => save()], ['stored with the draft in it', async () => stored()]])('%s: the club\'s days as published join, the hand-written day stays', async (_n, make) => {
    await make();
    await pushOwnWeek(A, WEEK);
    publish();
    expect(await seen()).toEqual([['3 מועדון', '4 מועדון', '5 מרוץ', '6 מועדון']]);
    expect(await due()).toEqual([3, 4, 5, 6].map(dateOf));
    expect(await pushOwnWeek(A, WEEK)).toMatchObject({ status: 'ok' });
    expect(onAccount()).toEqual(whole);
  });
  it('the coach\'s send of the club\'s week brings the other days and leaves the hand-written one', async () => {
    await race(); publish();
    expect(await pushWeekToAthlete({ supabase: w.client as never, athlete: { id: A, name: 'a', garmin_auth: { t: 1 } }, plannedWorkouts: club().parsed_workouts.workouts, weekStartDate: WEEK, planId: club().id, paceTarget: false } as never)).toMatchObject({ status: 'success' });
    expect(onAccount()).toEqual(whole);
  });
});

it('a draft over a week that was sent: the days as they were sent, not the draft\'s', async () => {
  w.tables.weekly_plan_versions.push({ id: 'v', plan_id: club().id, state: 'published', week_start: WEEK, athlete_id: null, published_at: '2026-12-19T00:00:00Z', version: 1, source: null, body: { workouts: [3, 4, 5, 6].map((d) => w.workout(d, 'מועדון')) } });
  await race();
  expect(onAccount()).toEqual(whole);
  expect(await due()).toEqual([3, 4, 5, 6].map(dateOf));
});
it('a published week goes whole, as before', async () => {
  publish();
  await race();
  expect(onAccount()).toEqual(whole);
});
it('no club week at all: a stored week that names nothing stays as it is', async () => {
  w.tables.weekly_plans.length = 0; stored({});
  expect(await seen()).toEqual([['3 טיוטה', '4 טיוטה', '5 מרוץ']]);
});

describe('whether the club\'s week is published was not read', () => {
  it('writing is refused, and nothing changes', async () => {
    clubFails();
    await expect(save()).rejects.toThrow();
    expect(w.tables.weekly_plans).toHaveLength(1);
  });
  it('a stored week: staff\'s send of the day goes alone; the runner\'s own send says it could not be read', async () => {
    const planId = stored(); clubFails();
    expect(await pushOwnWeek(A, WEEK)).toEqual({ status: 'failed', error: 'plan-not-read' });
    expect(await resendOwnDay(A, dateOf(4))).toMatchObject({ status: 'failed' });
    expect(garmin.creates).toBe(0);
    expect((await loadOwnWeek(A, WEEK)).notRead).toBe(true);
    await expect(plansForRunner(w.client as never, [mine()] as never, A)).rejects.toThrow();
    expect((await givenPlansOfMany(w.client as never, [mine()] as never)).given).toEqual([]);
    expect(await pushOwnWeek(A, WEEK, { planId, date: FRI })).toMatchObject({ status: 'ok' });
    expect(onAccount()).toEqual([`${FRI} מרוץ`]);
  });
  it('a trainee\'s race still goes with their coach\'s week: no day of the club\'s is theirs', async () => {
    Object.assign(w.tables.athletes[0], { is_academy: true });
    w.plan(A, [4, 5], 'אישי'); stored(); clubFails();
    expect(await pushOwnWeek(A, WEEK)).toMatchObject({ status: 'ok' });
    expect(onAccount()).toEqual([`${dateOf(4)} אישי`, `${FRI} מרוץ`]);
  });
});
