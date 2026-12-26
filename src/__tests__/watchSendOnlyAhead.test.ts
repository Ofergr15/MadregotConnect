// A send puts on the watch only what is still ahead: a day that has passed and a workout that was
// already run stay as they are, with the delivery row that ties the run to its workout. And a send
// with nothing left says so: never "sent".
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
const notifyAthlete = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete, notifyAthletes: vi.fn() }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/auth-session', () => ({ requireSession: async () => ({ ok: true, user: { isStaff: true, name: 'coach', athleteId: 'coach' } }), authError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), requireTraineeAccess: async () => ({ caller: {}, pair: { isAcademy: true, academyBandId: null, academyPaceOffsetSec: null } }), academyTraineesNotYours: async () => [] }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => false }));

const { WATCH_RESULTS_KEY } = await import('@/lib/week-setup/watch-results');
const { packCopies } = await import('@/lib/plans/pack-copies');
const { planWatchChanges } = await import('@/lib/watch/changes');
const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');
const { resendOwnDay } = await import('@/lib/watch/resend-day');
const { pushOwnWeek } = await import('@/lib/watch/own-week');
const { POST: pushWorkouts } = await import('@/app/api/garmin/push-workouts/route');
const { POST: academyResend } = await import('@/app/api/academy/dispatch/resend/route');
const { startDaySessionSend } = await import('@/lib/day-session/watch');

const rows = () => w.tables.workout_deliveries;
const push = (planId: string, days: number[], over: object = {}) => pushWeekToAthlete({
  supabase: w.client as never, athlete: { id: 'a', name: 'a', garmin_auth: { t: 1 } }, plannedWorkouts: days.map((d) => w.workout(d, 'חדש')) as never,
  weekStartDate: WEEK, planId, paceTarget: false, cleanDayOnce: true, ...over,
});
const post = async (route: (r: never) => Promise<Response>, body: unknown) => {
  const res = await route(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }) as never);
  return { status: res.status, body: await res.json() };
};

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); notifyAthlete.mockClear(); w.runner('a'); });
afterEach(() => vi.useRealTimers());

describe('"send again" in the middle of the week', () => {
  it('leaves the days that passed: their workouts, their rows, the mark of the run', async () => {
    const id = w.plan(null, [0, 1, 4], 'מועדון');
    const ran = w.delivery('a', id, 0, { device_confirmed_at: '2026-12-20T06:00:00Z' });
    const notRun = w.delivery('a', id, 1);
    w.delivery('a', id, 4);
    const r = await push(id, [0, 1, 4]);
    expect(r).toMatchObject({ status: 'success', workoutIds: ['w1'] });
    expect(onAccount()).toEqual([`${dateOf(0)} קודם`, `${dateOf(1)} קודם`, `${dateOf(4)} חדש`]);
    expect(rows().filter((x) => [ran, notRun].includes(x.id as string)).map((x) => x.status)).toEqual(['success', 'success']);
    expect(rows().find((x) => x.id === ran)?.device_confirmed_at).toBeTruthy();
  });

  it.each([['marked on the delivery', true], ["known only by Garmin's id on the run", false]])("today's workout already run (%s) is not sent again", async (_n, marked) => {
    const id = w.plan(null, [3, 4], 'מועדון');
    const d = w.delivery('a', id, 3, marked ? { device_confirmed_at: '2026-12-23T06:00:00Z' } : {});
    if (!marked) w.tables.athlete_activities.push({ id: 'run', athlete_id: 'a', garmin_workout_id: rows()[0].garmin_workout_id });
    await push(id, [3, 4]);
    expect(onAccount()).toEqual([`${dateOf(3)} קודם`, `${dateOf(4)} חדש`]);
    expect(rows().some((x) => x.id === d)).toBe(true);
  });

  it('the evening session of a two-a-day still goes when only the morning was run', async () => {
    const id = w.plan(null, [3], 'מועדון');
    w.delivery('a', id, 3, { device_confirmed_at: '2026-12-23T06:00:00Z' });
    const evening = { ...w.workout(3, 'ערב'), workoutKey: 'day-3-part-2-evening' };
    await pushWeekToAthlete({ supabase: w.client as never, athlete: { id: 'a', name: 'a', garmin_auth: { t: 1 } }, plannedWorkouts: [w.workout(3, 'בוקר'), evening] as never, weekStartDate: WEEK, planId: id, paceTarget: false, cleanDayOnce: true });
    expect(onAccount()).toEqual([`${dateOf(3)} ערב`, `${dateOf(3)} קודם`]);
  });

  it("a coach's personal workout for today does not delete the club workout already run", async () => {
    const club = w.plan(null, [3], 'מועדון');
    const d = w.delivery('a', club, 3, { device_confirmed_at: '2026-12-23T06:00:00Z' });
    const own = w.plan('a', [3], 'אישי');
    await push(own, [3]);
    expect(rows().some((x) => x.id === d)).toBe(true);
    expect(onAccount()).toEqual([`${dateOf(3)} חדש`, `${dateOf(3)} קודם`]);
  });

  it('a workout of today that was not run is replaced, as before', async () => {
    const id = w.plan(null, [3], 'מועדון');
    w.delivery('a', id, 3);
    await push(id, [3]);
    expect(onAccount()).toEqual([`${dateOf(3)} חדש`]);
    expect(rows()).toHaveLength(1);
  });
});

describe('nothing left to send', () => {
  it('the sender says so, touches nothing and tells nobody', async () => {
    const id = w.plan(null, [0, 1], 'מועדון');
    w.delivery('a', id, 0);
    expect(await push(id, [0, 1])).toMatchObject({ nothingSent: true, behind: true, workoutIds: [] });
    expect(garmin.creates).toBe(0);
    expect(rows()).toHaveLength(1);
    expect(notifyAthlete).not.toHaveBeenCalled();
  });

  it('another workout has the key of the one that was run: 409 with the day, in both sends, and the same code', async () => {
    const id = w.plan('a', [3], 'חדש');
    w.delivery('a', id, 3, { device_confirmed_at: '2026-12-23T06:00:00Z', workout_data: { workoutName: 'קודם' } });
    const body = { planId: id, weekStartDate: WEEK, athleteIds: ['a'], workouts: [w.workout(3, 'חדש')] };
    const days = [dateOf(3)];
    expect(await post(pushWorkouts as never, body)).toMatchObject({ status: 409, body: { code: 'nothing_to_send', reason: 'ran-unclear', days, unclearDays: days } });
    expect(await post(academyResend as never, { athleteId: 'a', weekStart: WEEK })).toMatchObject({ status: 409, body: { error: 'nothing-to-send', days, unclearDays: days } });
    expect(onAccount()).toEqual([`${dateOf(3)} קודם`]);
    // The one that was run: as before, with no day.
    rows()[0].workout_data = { workoutName: 'חדש' };
    for (const r of [await post(pushWorkouts as never, body), await post(academyResend as never, { athleteId: 'a', weekStart: WEEK })]) {
      expect(r.status).toBe(409);
      for (const field of ['reason', 'days', 'unclearDays']) expect(r.body).not.toHaveProperty(field);
    }
  });

  it("the coach's send of a past week: 409 with a sentence, the record as it was, no status", async () => {
    const id = w.plan(null, [0, 1], 'מועדון', { status: 'partial' });
    const had = { a: { name: 'a', ok: true, at: '2026-12-19T10:00:00.000Z' } };
    w.tables.app_settings.push({ key: WATCH_RESULTS_KEY, value: JSON.stringify({ [WEEK]: { at: '2026-12-19T10:00:00.000Z', by: 'coach', runners: had } }), updated_at: '2026-12-19T10:00:00.000Z' });
    const r = await post(pushWorkouts as never, { planId: id, weekStartDate: WEEK, wholeWeek: true, batches: [{ workouts: [w.workout(0, 'x')], athleteIds: ['a'] }] });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: 'nothing_to_send' });
    expect(JSON.parse(String(w.tables.app_settings.find((x) => x.key === WATCH_RESULTS_KEY)!.value))[WEEK].runners).toEqual(had);
    expect(w.tables.weekly_plans[0].status).toBe('partial');
  });

  it("a resend from the plan history: the days that have passed stay as they are in Garmin", async () => {
    const id = w.plan(null, [0, 1, 4], 'מועדון');
    for (const d of [0, 1, 4]) w.delivery('a', id, d);
    const before = rows().map((x) => x.id);
    const body = { planId: id, weekStartDate: WEEK, workouts: [], athleteIds: ['a'], byAthleteGroup: true };
    expect((await post(pushWorkouts as never, body)).status).toBe(200);
    expect(onAccount()).toEqual([`${dateOf(0)} קודם`, `${dateOf(1)} קודם`, `${dateOf(4)} מועדון`]);
    expect(rows().map((x) => x.id)).toEqual(expect.arrayContaining(before.slice(0, 2)));
    vi.setSystemTime(new Date('2026-12-26T10:00:00Z'));
    const creates = garmin.creates;
    expect(await post(pushWorkouts as never, body)).toMatchObject({ status: 409, body: { code: 'nothing_to_send' } });
    expect(garmin.creates).toBe(creates);
  });

  it("the academy coach's \"send again\": the days that have passed stay, a later one is replaced", async () => {
    w.tables.athletes[0].is_academy = true;
    const id = w.plan('a', [0, 1, 4], 'אישי');
    for (const d of [0, 1, 4]) w.delivery('a', id, d);
    expect(await post(academyResend as never, { athleteId: 'a', weekStart: WEEK })).toMatchObject({ status: 200 });
    expect(onAccount()).toEqual([`${dateOf(0)} קודם`, `${dateOf(1)} קודם`, `${dateOf(4)} אישי`]);
  });

  it('a runner with nothing left is not among those who got it', async () => {
    const id = w.plan(null, [3], 'מועדון');
    w.runner('b');
    w.delivery('a', id, 3, { device_confirmed_at: '2026-12-23T06:00:00Z' });
    const r = await post(pushWorkouts as never, { planId: id, weekStartDate: WEEK, wholeWeek: true, batches: [{ workouts: [w.workout(3, 'x')], athleteIds: ['a', 'b'] }] });
    expect(r.status).toBe(200);
    expect(r.body.results.map((x: { athleteId: string; status: string }) => [x.athleteId, x.status])).toEqual([['b', 'success'], ['a', 'failed']]);
    expect(r.body.results[1].error).toMatch(/אין מה לשלוח/);
  });

  it("the academy's send again, the runner's own day and own week", async () => {
    w.plan('a', [0, 1], 'אקדמיה');
    Object.assign(w.tables.athletes[0], { is_academy: true });
    expect(await post(academyResend as never, { athleteId: 'a', weekStart: WEEK })).toMatchObject({ status: 409, body: { error: 'nothing-to-send', message: expect.stringMatching(/אין מה לשלוח/) } });
    expect(await resendOwnDay('a', dateOf(0))).toEqual({ status: 'no-workout' });
    expect(await pushOwnWeek('a', WEEK)).toEqual({ status: 'no-workouts' });
    expect(garmin.creates).toBe(0);
  });

  it('a one-day session of a past date: nothing queued, and its copy stays on the watch', async () => {
    w.delivery('a', null, 1, { workout_key: `day:${dateOf(1)}` });
    const s = await startDaySessionSend({ date: dateOf(1), title: 'x', steps: w.workout(1, 'x').steps } as never, ['a'], null);
    await s.work;
    expect(s.queued).toBe(0);
    expect(onAccount()).toEqual([`${dateOf(1)} קודם`]);
  });

  it('a one-day session of today that was already run stays on the watch, and is not a failure', async () => {
    const d = w.delivery('a', null, 3, { workout_key: `day:${dateOf(3)}`, device_confirmed_at: '2026-12-23T06:00:00Z' });
    const s = await startDaySessionSend({ date: dateOf(3), title: 'x', steps: w.workout(3, 'x').steps } as never, ['a'], null);
    await s.work;
    expect(onAccount()).toEqual([`${dateOf(3)} קודם`]);
    expect(rows().map((x) => x.id)).toEqual([d]);
  });
});

describe("the coach's note", () => {
  const NOTE = 'נפגשים ליד המים';
  const noted = (d: number) => [{ ...w.workout(d, 'חדש'), description: NOTE }] as never;
  const sentNotes = () => rows().map((x) => (x.workout_data as { description?: string }).description);

  it("goes with a trainee's own week and a one-day session, not with the club week", async () => {
    await push(w.plan(null, [4], 'מועדון'), [4], { plannedWorkouts: noted(4) });
    expect(sentNotes()).toEqual(['Added by Madregot app']);
    rows().length = 0;
    await push(w.plan('a', [5], 'אישי'), [5], { plannedWorkouts: noted(5) });
    expect(sentNotes()).toEqual([NOTE]);
    rows().length = 0;
    await push('', [6], { planId: null, deliveryKey: `day:${dateOf(6)}`, plannedWorkouts: noted(6) });
    expect(sentNotes()).toEqual([NOTE]);
  });

  it('is no change on a club week that was sent without it', async () => {
    const id = w.plan(null, [4], 'מועדון');
    const week = w.tables.weekly_plans.find((p) => p.id === id) as { parsed_workouts: { workouts: object[] } };
    Object.assign(week.parsed_workouts.workouts[0], { description: NOTE });
    await push(id, [4], { plannedWorkouts: packCopies(week.parsed_workouts as never)!.group2.workouts });
    expect((await planWatchChanges(id)).days).toEqual([]);
  });
});
