// A rest row left in a published week ("מנוחה", no steps) is not a workout: nothing is created on
// a watch for it, nobody is told of one, and it is never failed or missing. The day is still cleared
// of the workout an earlier send put there, as it always was (the empty workout used to take its place).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => true }));

const { notifyAthlete } = await import('@/lib/push');
const { pushToAthletes, pushSummary } = await import('@/lib/plan-builder/server');
const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');
const { missingForAthletes } = await import('@/lib/watch/missing');
const { appleProvider, enqueueAppleWeek } = await import('@/lib/watch/providers/apple');
const { planWatchStatus } = await import('@/lib/plans/watch-status');
const { watchSentCopy } = await import('@/lib/notifications/watch-push-copy');
const { buildPlannedWorkout } = await import('@/lib/academy/adherence');

const rest = (d: number) => ({ dayOfWeek: d, name: 'מנוחה', workoutKey: `day-${d}-part-1-single`, steps: [] });
const w0 = (...a: Parameters<ReturnType<typeof watchWorld>['workout']>) => watchWorld().workout(...a);
const rows = () => w.tables.workout_deliveries;
const builderWeek = (workouts: unknown[]) => {
  const plan_id = w.plan(null, [], '', { parsed_workouts: { workouts } });
  return { id: 'v', plan_id, week_start: WEEK, athlete_id: null, state: 'published', body: { workouts } } as never;
};
const runner = () => w.tables.athletes.find((a) => a.id === 'a')! as never;
const garminSend = (planId: string, plannedWorkouts: unknown[]) => pushWeekToAthlete({
  supabase: w.client as never, athlete: { id: 'a', name: 'a', garmin_auth: { t: 1 } }, plannedWorkouts: plannedWorkouts as never,
  weekStartDate: WEEK, planId, paceTarget: false, cleanDayOnce: true,
});

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); vi.mocked(notifyAthlete).mockClear(); w = watchWorld(); w.runner('a'); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

/** A Garmin that refuses a workout with no steps. */
function refuseEmpty() {
  const real = FakeGarminClient.prototype.createWorkout;
  vi.spyOn(FakeGarminClient.prototype, 'createWorkout').mockImplementation(async function (this: FakeGarminClient, workout) {
    if (!workout.workoutSegments[0].workoutSteps.length) throw new Error('Garmin (400)');
    return real.call(this, workout);
  });
}

describe('a club week published from the plan builder with a rest row', () => {
  it('sends the workouts and creates nothing for the rest day', async () => {
    await pushToAthletes(w.client as never, builderWeek([w.workout(4, 'אימון'), rest(5)]), [runner()]);
    expect(onAccount()).toEqual([`${dateOf(4)} אימון`]);
    expect(garmin.creates).toBe(1);
    expect(w.tables.plan_push_status[0].state).toBe('sent');
  });

  it('Garmin refuses an empty workout: the days after the rest day still arrive', async () => {
    refuseEmpty();
    await pushToAthletes(w.client as never, builderWeek([w.workout(3, 'לפני'), rest(4), w.workout(5, 'אחרי')]), [runner()]);
    expect(onAccount()).toEqual([`${dateOf(3)} לפני`, `${dateOf(5)} אחרי`]);
    expect(rows().map((r) => r.status)).toEqual(['success', 'success']);
    expect(w.tables.plan_push_status[0].state).toBe('sent');
  });

  it('a day turned into rest: the workout sent before goes off the watch, and no empty one comes', async () => {
    const v = builderWeek([w.workout(4, 'אימון'), rest(5)]) as { plan_id: string };
    w.delivery('a', v.plan_id, 5);
    await pushToAthletes(w.client as never, v as never, [runner()]);
    expect(onAccount()).toEqual([`${dateOf(4)} אימון`]);
    expect(rows().map((r) => r.workout_date)).toEqual([dateOf(4)]);
  });

  it('the old workout cannot be deleted: the days after it still arrive', async () => {
    const v = builderWeek([rest(4), w.workout(5, 'אחרי')]) as { plan_id: string };
    w.delivery('a', v.plan_id, 4);
    vi.spyOn(FakeGarminClient.prototype, 'deleteWorkout').mockRejectedValue(new Error('Garmin (500)'));
    await pushToAthletes(w.client as never, v as never, [runner()]);
    expect(onAccount()).toEqual([`${dateOf(4)} קודם`, `${dateOf(5)} אחרי`]);
    expect(w.tables.plan_push_status[0].state).toBe('sent');
  });
});

describe('a new workout arrived and Garmin would not delete the earlier one (S97)', () => {
  const send = async () => {
    const v = builderWeek([w.workout(4, 'חדש')]) as { plan_id: string };
    w.delivery('a', v.plan_id, 4);
    await pushToAthletes(w.client as never, v as never, [runner()]);
    return pushSummary(w.client as never, 'v');
  };
  it("still sent, and the coach's list says the old one may be there", async () => {
    vi.spyOn(FakeGarminClient.prototype, 'deleteWorkout').mockRejectedValue(new Error('Garmin (500)'));
    const { sent, failed, athletes } = await send();
    expect(w.tables.plan_push_status[0]).toMatchObject({ state: 'sent', error_code: 'old_not_removed', retry_at: null });
    expect([sent, failed]).toEqual([1, 0]);
    expect(athletes[0]).toMatchObject({ state: 'sent', oldStays: true, code: 'old-not-removed', days: [dateOf(4)] });
  });
  it('it is off the account already: a plain "sent", and its row goes', async () => {
    vi.spyOn(FakeGarminClient.prototype, 'deleteWorkout').mockImplementation(async (id: string) => { garmin.account.delete(id); throw new Error('Garmin (404)'); });
    const { athletes } = await send();
    expect(athletes[0]).not.toHaveProperty('oldStays');
    expect(rows()).toHaveLength(1);
  });
  it("the club's workout under a personal one is said too; a rest day, where nothing new goes, is as before", async () => {
    vi.spyOn(FakeGarminClient.prototype, 'deleteWorkout').mockRejectedValue(new Error('Garmin (500)'));
    Object.assign(runner(), { is_academy: true });
    const club = w.plan(null, [4, 5], 'מועדון');
    w.delivery('a', club, 4); w.delivery('a', club, 5);
    const own = w.plan('a', [], '', { parsed_workouts: { workouts: [w.workout(4, 'אישי'), rest(5)] } });
    expect(await garminSend(own, [w.workout(4, 'אישי'), rest(5)])).toMatchObject({ status: 'success', oldStays: [dateOf(4)] });
  });
  it('a clean send adds nothing', async () => {
    const { athletes } = await send();
    expect(w.tables.plan_push_status[0]).toMatchObject({ state: 'sent', error_code: null });
    expect(athletes[0]).not.toHaveProperty('oldStays');
  });
});

it('nothing but rest: the day is cleared, nothing is created and nobody is told of a workout', async () => {
  const id = w.plan(null, [], '');
  w.delivery('a', id, 5);
  expect(await garminSend(id, [rest(5)])).toMatchObject({ status: 'success', workoutIds: [] });
  expect(onAccount()).toEqual([]);
  expect(rows()).toEqual([]);
  expect(notifyAthlete).not.toHaveBeenCalled();
});

it('the push speaks of the workout alone, not of the rest day', async () => {
  const text = async (week: unknown[]) => {
    vi.mocked(notifyAthlete).mockClear();
    await garminSend(w.plan(null, [], ''), week);
    const o = vi.mocked(notifyAthlete).mock.calls[0][0] as unknown as { copy: (l: string) => unknown; url: string };
    return [o.copy('he'), o.url];
  };
  expect(await text([w.workout(4, 'אימון'), rest(5)])).toEqual(await text([w.workout(4, 'אימון')]));
});

it("a trainee's rest day stays theirs: the club's workout does not land on it", async () => {
  Object.assign(runner(), { is_academy: true });
  w.plan('a', [], '', { parsed_workouts: { workouts: [w.workout(4, 'אישי'), rest(5)] } });
  await garminSend(w.plan(null, [5], 'מועדון'), [w.workout(5, 'מועדון')]);
  expect(onAccount()).toEqual([]);
});

describe("the push for a club week, to a trainee who also has a week of their own", () => {
  const club = [3, 4, 5].map((d) => w0(d, `מועדון ${d}`));
  /** What the runner is told after `week` was sent, or null when they are told nothing. */
  const told = async (week: unknown[]) => {
    vi.mocked(notifyAthlete).mockClear();
    expect(await garminSend(w.plan(null, [], ''), week)).toMatchObject({ status: 'success' });
    const o = vi.mocked(notifyAthlete).mock.calls[0]?.[0] as unknown as { copy: (l: string) => unknown; url: string } | undefined;
    return o ? [o.copy('he'), o.copy('en'), o.url] : null;
  };
  const own = (workouts: unknown[]) => { Object.assign(runner(), { is_academy: true }); return w.plan('a', [], '', { parsed_workouts: { workouts } }); };
  /** The message about `week` to somebody with no week of their own. */
  const plain = async (week: unknown[]) => { const text = await told(week); w = watchWorld(); w.runner('a'); return text; };

  it("a rest day of their own: the club's workout of that day is not named", async () => {
    const want = await plain([club[0], club[2]]);
    own([rest(4)]);
    expect(await told(club)).toEqual(want);
    expect(onAccount()).toEqual([`${dateOf(3)} מועדון 3`, `${dateOf(5)} מועדון 5`]);
  });

  it("a workout of their own: the club's workout of that day is not named", async () => {
    const want = await plain([club[0], club[2]]);
    w.delivery('a', own([w.workout(4, 'אישי')]), 4);
    expect(await told(club)).toEqual(want);
  });

  it('every day is their own: no message', async () => {
    const id = own([rest(3), w.workout(4, 'אישי'), rest(5)]);
    w.delivery('a', id, 4);
    expect(await told(club)).toBeNull();
    expect(garmin.creates).toBe(0);
  });

  it('a member with no week of their own gets the message as it always was', async () => {
    const [he, , url] = (await told(club))!;
    expect(he).toEqual(watchSentCopy('he', club as never, { weekStartDate: WEEK, today: dateOf(3), updated: false }));
    expect(url).toBe(`/dashboard/program?week=${WEEK}`);
  });

  it("their coach's own week still names its own workouts", async () => {
    const id = own([w.workout(4, 'אישי'), rest(5)]);
    await garminSend(id, [w.workout(4, 'אישי'), rest(5)]);
    expect(notifyAthlete).toHaveBeenCalledTimes(1);
  });
});

describe('no screen or reminder calls a rest day missing', () => {
  it("the runner's watch card, the evening reminder and the coach's tracking", async () => {
    const id = w.plan(null, [], '', { parsed_workouts: { workouts: [w.workout(4, 'אימון'), rest(5)] } });
    w.runner('b'); w.delivery('b', id, 4);
    expect((await missingForAthletes([runner()], WEEK, dateOf(3), w.client as never)).get('a')).toMatchObject({ expected: [dateOf(4)] });
    rows().push({ id: 'f', athlete_id: 'a', plan_id: id, workout_date: WEEK, status: 'failed', garmin_workout_id: null, error_message: 'x', created_at: '2026-12-22T00:00:00Z' });
    const a = (await planWatchStatus(id, WEEK)).runners.find((r) => r.athleteId === 'a')!;
    expect([a.days[4], a.days[5]]).toEqual(['failed', 'none']);
  });

  describe("a club member's own academy week rests on a day the club trains", () => {
    const club = () => { const id = w.plan(null, [4, 5], 'מועדון'); w.runner('b'); w.delivery('b', id, 4); return id; };
    const own = (o: Record<string, unknown> = {}) => w.plan('a', [], '', { parsed_workouts: { workouts: [w.workout(4, 'אישי'), rest(5)] }, ...o });
    const expected = async () => (await missingForAthletes([runner()], WEEK, dateOf(3), w.client as never)).get('a')!.expected;

    it("the club's workout and a one-day session are not missing on that day", async () => {
      Object.assign(runner(), { is_academy: true });
      club(); own();
      w.daySession(5);
      w.delivery('a', null, 5, { workout_key: `day:${dateOf(5)}`, status: 'failed', garmin_workout_id: null });
      expect(await expected()).toEqual([dateOf(4)]);
    });

    it('a week not published yet, or of someone who left the academy, changes nothing', async () => {
      club(); own();
      expect(await expected()).toEqual([dateOf(4), dateOf(5)]);
      Object.assign(runner(), { is_academy: true });
      w.tables.weekly_plans.find((p) => p.athlete_id === 'a')!.status = 'draft';
      expect(await expected()).toEqual([dateOf(4), dateOf(5)]);
    });
  });

  it("the coach's alert reads the row as rest", () => {
    expect(buildPlannedWorkout(rest(5) as never, dateOf(5))).toMatchObject({ restRow: true });
    expect(buildPlannedWorkout(w.workout(4, 'אימון') as never, dateOf(4))).not.toHaveProperty('restRow');
  });
});

describe('Apple', () => {
  const input = (planId: string, workouts: unknown[]) => ({
    supabase: w.client, athlete: { id: 'a', name: 'a', max_hr_bpm: null }, plannedWorkouts: workouts, weekStartDate: WEEK, planId, paceTarget: false,
  }) as never;

  it('no row is queued for the rest day, and the workout queued before is taken back', async () => {
    const id = w.plan(null, [], '');
    await enqueueAppleWeek(input(id, [w.workout(5, 'אימון')]));
    expect(await enqueueAppleWeek(input(id, [rest(5)]))).toEqual({ inserted: 0, kept: 0, superseded: 1 });
  });

  it('nothing but rest: nobody is told of a workout', async () => {
    expect(await appleProvider.deliverWeek(input(w.plan(null, [], ''), [rest(5)]))).toMatchObject({ status: 'success' });
    expect(notifyAthlete).not.toHaveBeenCalled();
  });
});
