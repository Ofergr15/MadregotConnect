// A coach moved one runner's session to another day. Only the coach's send knew it: the runner's own send ("send to the
// watch"), and the one after a Garmin reconnect, put it back on the day the plan has it. Now it stays where it is. The
// real senders on a Garmin account and an iPhone queue in memory; synthetic people.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, WEEK, dateOf, garmin, watchWorld } from './helpers/watch-world';

const SUNDAY = new Date('2026-12-20T10:00:00Z');
const TUESDAY = new Date('2026-12-22T10:00:00Z');
let w: ReturnType<typeof watchWorld>;
let client: { from: (t: string) => unknown };
let notRead = false;
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: async () => {} }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => client }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => {} }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireAthlete: async () => ({ ok: true, user: { athleteId: 'a' } }) }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => true }));
// The limit of five an hour has its own test (meWatchResend).
vi.mock('@/lib/academy/intake', async (orig) => ({ ...(await orig<object>()), createRateLimiter: () => Object.assign(() => true, { giveBack: () => {} }) }));
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<object>()), isFeatureEnabled: async () => true }));

const { sendWaitingAfterReconnect } = await import('@/lib/watch/reconnect');
const { pushOwnWeek } = await import('@/lib/watch/own-week');
const { POST } = await import('@/app/api/my-watch/route');
const { POST: resendRoute } = await import('@/app/api/me/watch/resend/route');
const { resendOwnDay } = await import('@/lib/watch/resend-day');
const { withSendLock } = await import('@/lib/watch/send-lock');
const { normalizeWorkoutParts } = await import('@/lib/plans/normalize-plan');

const tap = async () => { const r = await POST(new Request('http://x/api/my-watch', { method: 'POST' })); return { status: r.status, body: await r.json() }; };
const answers = (data: unknown, error: unknown = null) => {
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'in', 'is', 'eq', 'gte', 'lte', 'limit', 'order']) b[m] = () => b;
  b.then = (ok: (v: unknown) => unknown) => ok({ data, error });
  return b;
};
const KEY = (dow: number) => `day-${dow}-part-1-single`;
/** Already on the watch (or, with `o`, not): an id and a name of its own. */
const had = (plan: string, dow: number, key = KEY(dow), o: Record<string, unknown> = {}) => {
  const id = `had-${dow}-${key}-${o.status ?? ''}`;
  w.delivery('a', plan, dow, { workout_key: key, garmin_workout_id: id, ...o });
  if (o.status === undefined) garmin.account.set(id, { date: dateOf(dow), name: `old ${key.slice(4, 5)}`, target: null });
};
/** The account, "weekday name": what was there is "old <its day in the plan>", what was sent now is "new". */
const watch = () => [...garmin.account.values()].map((x) => `${Number(x.date.slice(8)) - 20} ${x.name}`).sort();
const rows = () => w.tables.workout_deliveries.map((r) => `${r.workout_date} ${r.workout_key} ${r.status} ${r.superseded_at ?? ''}`).sort();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: TUESDAY });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  w = watchWorld(); notRead = false;
  client = { ...w.client, from: (t: string) => {
    if (t === 'athlete_devices') return answers([{ athlete_id: 'a' }]);
    const q = w.client.from(t);
    if (t === 'workout_deliveries') {
      const select = q.select.bind(q);
      q.select = (cols: string, ...rest: unknown[]) => (notRead && /garmin_workout_id, created_at/.test(cols) ? answers(null, { code: '57014', message: 'timeout' }) : select(cols, ...rest));
    }
    return q;
  } };
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const DOORS: Array<[string, () => Promise<unknown>]> = [
  ['they tap "send to the watch"', async () => { expect((await tap()).status).toBe(200); }],
  ['they reconnect Garmin', () => sendWaitingAfterReconnect('a')],
];
const PLANS: Array<[string, Record<string, unknown>, (days: number[]) => string]> = [
  ['the club week', {}, (days) => w.plan(null, days, 'new')],
  ["a trainee's own week", { is_academy: true }, (days) => w.plan('a', days, 'new')],
  ['a week written by hand', {}, (days) => { w.delivery('other', w.plan(null, days, 'club'), 4); garmin.account.clear(); return w.plan('a', days, 'new', {}, { manual: true }); }],
];

describe.each(DOORS)('%s', (door, go) => {
  describe.each(PLANS)('%s', (_name, who, make) => {
    it('Monday moved to Wednesday, today is Tuesday: it stays, Monday stays empty, the other days go', async () => {
      w.runner('a', who);
      const plan = make([1, 2, 3, 4]);
      had(plan, 3, KEY(1));
      had(plan, 3);
      const sent = await go();
      if (door.includes('reconnect')) expect(sent).toBe(2); // Tuesday and Thursday, and not Monday
      expect(watch()).toEqual(['2 new', '3 new', '3 old 1', '4 new']);
    });

    it('Wednesday moved to Monday, today is Sunday: the day it left is still ahead, and it stays on Monday', async () => {
      vi.setSystemTime(SUNDAY);
      w.runner('a', who);
      const plan = make([1, 3, 4]);
      had(plan, 1);
      had(plan, 1, KEY(3));
      await go();
      expect(watch()).toEqual(['1 new', '1 old 3', '4 new']);
    });
  });
});

describe('the day a session left has a second one that was not moved', () => {
  const two = () => normalizeWorkoutParts({ workouts: [w.workout(1, 'new'), w.workout(1, 'new b'), w.workout(3, 'new')] as never }).workouts;
  it('Garmin: the second one goes there as usual, and the moved one stays', async () => {
    vi.setSystemTime(SUNDAY);
    w.runner('a');
    const plan = w.plan(null, [1], 'new');
    w.tables.weekly_plans[0].parsed_workouts = { workouts: two() };
    had(plan, 3, two()[0].workoutKey);
    had(plan, 3);
    await tap();
    expect(watch()).toEqual(['1 new b', '3 new', '3 old 1']);
  });

  it('Apple Watch: the same, with a workout the iPhone has not collected yet', async () => {
    vi.setSystemTime(SUNDAY);
    w.runner('a', { garmin_auth: null });
    const plan = w.plan(null, [1], 'new');
    w.tables.weekly_plans[0].parsed_workouts = { workouts: two() };
    const [moved, second, wednesday] = two().map((x) => x.workoutKey!);
    had(plan, 3, moved, { provider: 'apple', status: 'pending', garmin_workout_id: null, superseded_at: null });
    expect((await tap()).status).toBe(200);
    expect(rows()).toEqual([`${dateOf(1)} ${second} pending `, `${dateOf(3)} ${moved} pending `, `${dateOf(3)} ${wednesday} pending `].sort());
    // The iPhone's queue says nothing of a Garmin: with one connected, the session is not there yet and goes to its day.
    w.tables.athletes[0].garmin_auth = { t: 1 };
    await tap();
    expect(watch()).toEqual(['1 new', '1 new b', '3 new']);
  });
});

it.each([
  ['it failed', { status: 'failed', garmin_workout_id: null }],
  ['it was never confirmed', { status: 'pending' }],
])('a row on another day does not count when %s: the session goes to its own day', async (_why, o) => {
  vi.setSystemTime(SUNDAY);
  w.runner('a');
  had(w.plan(null, [1, 4], 'new'), 3, KEY(1), o);
  await tap();
  expect(watch()).toEqual(['1 new', '4 new']);
});

it('it was moved back since, and the older row is still there: its own day is where it is, and it is sent there', async () => {
  vi.setSystemTime(SUNDAY);
  w.runner('a');
  const plan = w.plan(null, [1], 'new');
  had(plan, 3, KEY(1));
  had(plan, 1, KEY(1), { created_at: '2026-12-19T12:00:00Z' });
  await tap();
  expect(watch()).toEqual(['1 new']);
});

it('where the sessions are could not be read: nothing goes, nothing is taken off, and they are told', async () => {
  w.runner('a');
  const plan = w.plan(null, [1, 2, 3], 'new');
  had(plan, 3, KEY(1));
  const before = [watch(), rows()];
  notRead = true;
  expect(await tap()).toMatchObject({ status: 502, body: { code: 'plan-not-read' } });
  expect(await sendWaitingAfterReconnect('a')).toBe(0);
  expect([watch(), rows()]).toEqual(before);
});

it('only a moved session is left: the answer is what is on the watch, nothing is sent and nothing is counted', async () => {
  vi.setSystemTime(SUNDAY);
  w.runner('a');
  had(w.plan(null, [1], 'new'), 3, KEY(1));
  const { status, body } = await tap();
  expect(status).toBe(200);
  expect(body.onWatch).toEqual([dateOf(3)]);
  expect(await sendWaitingAfterReconnect('a')).toBe(0);
  expect([watch(), garmin.creates]).toEqual([['3 old 1'], 0]);
});

it("staff's own send of a workout they have just written goes where they wrote it, as before", async () => {
  w.runner('a');
  const plan = w.plan('a', [4], 'new', {}, { manual: true });
  had(plan, 3, KEY(4));
  expect(await pushOwnWeek('a', WEEK, { planId: plan, date: dateOf(4) })).toMatchObject({ status: 'ok' });
  expect(watch()).toEqual(['4 new']);
});

describe('"send this day again"', () => {
  const again = async (dow: number) => {
    const r = await resendRoute(new Request('http://x/api/me/watch/resend', { method: 'POST', body: JSON.stringify({ date: dateOf(dow) }) }));
    return { status: r.status, body: await r.json() };
  };
  const two = () => normalizeWorkoutParts({ workouts: [w.workout(1, 'new'), w.workout(1, 'new b'), w.workout(3, 'new')] as never }).workouts;
  beforeEach(() => { vi.setSystemTime(SUNDAY); });

  it.each(PLANS)('%s: the day holds only the moved session: a plain yes with nothing sent, and it stays', async (_name, who, make) => {
    w.runner('a', who);
    const plan = make([1, 3]);
    had(plan, 3, KEY(1));
    expect(await resendOwnDay('a', dateOf(1))).toEqual({ status: 'ok', sent: 0, movedByCoach: true });
    expect([watch(), garmin.creates]).toEqual([['3 old 1'], 0]);
    // The day it stands on: that day's own goes, and it stays beside it.
    expect(await resendOwnDay('a', dateOf(3))).toMatchObject({ status: 'ok', sent: 1 });
    expect(watch()).toEqual(['3 new', '3 old 1']);
  });

  it('what the app gets for it: 200 and ok, which it never shows as a failure', async () => {
    w.runner('a');
    had(w.plan(null, [1], 'new'), 3, KEY(1));
    expect(await again(1)).toEqual({ status: 200, body: { ok: true, sent: 0, date: dateOf(1), movedByCoach: true } });
  });

  describe.each([['Garmin', { t: 1 }], ['Apple Watch', null]])('nothing to send, or something: %s', (_watch, garmin_auth) => {
    const note = () => ({ ...w.workout(1, 'note'), steps: [] });
    const day = async (list: unknown[], moved: boolean) => {
      w.runner('a', { garmin_auth });
      const plan = w.plan(null, [1], 'new');
      const { workouts } = normalizeWorkoutParts({ workouts: list as never });
      w.tables.weekly_plans[0].parsed_workouts = { workouts };
      if (moved) had(plan, 3, workouts[0].workoutKey, garmin_auth ? {} : { provider: 'apple', status: 'pending', garmin_workout_id: null, superseded_at: null });
      return again(1);
    };
    it('a day of rest or a note: 0, and nobody moved anything', async () => {
      expect(await day([note()], false)).toEqual({ status: 200, body: { ok: true, sent: 0, date: dateOf(1) } });
    });
    it('the moved session beside a note: 0, and it was moved', async () => {
      expect(await day([w.workout(1, 'new'), note()], true)).toEqual({ status: 200, body: { ok: true, sent: 0, date: dateOf(1), movedByCoach: true } });
    });
    it('the moved session beside one that goes: 1, and nothing about the move', async () => {
      expect(await day([w.workout(1, 'new'), w.workout(1, 'new b')], true)).toEqual({ status: 200, body: { ok: true, sent: 1, date: dateOf(1) } });
    });
  });

  it('a second session of that day goes, on Garmin and on Apple Watch', async () => {
    w.runner('a');
    const plan = w.plan(null, [1], 'new');
    w.tables.weekly_plans[0].parsed_workouts = { workouts: two() };
    const [moved, second] = two().map((x) => x.workoutKey!);
    had(plan, 3, moved);
    expect(await resendOwnDay('a', dateOf(1))).toMatchObject({ status: 'ok', sent: 1 });
    expect(watch()).toEqual(['1 new b', '3 old 1']);

    w.tables.athletes[0].garmin_auth = null;
    w.tables.workout_deliveries.length = 0;
    had(plan, 3, moved, { provider: 'apple', status: 'pending', garmin_workout_id: null, superseded_at: null });
    expect(await resendOwnDay('a', dateOf(1))).toMatchObject({ status: 'ok', sent: 1 });
    expect(rows()).toEqual([`${dateOf(1)} ${second} pending `, `${dateOf(3)} ${moved} pending `].sort());
  });

  it('where the sessions are could not be read: nothing goes, and they are told', async () => {
    w.runner('a');
    had(w.plan(null, [1], 'new'), 3, KEY(1));
    notRead = true;
    expect(await again(1)).toEqual({ status: 502, body: { error: 'plan-not-read' } });
    expect([watch(), garmin.creates]).toEqual([['3 old 1'], 0]);
  });
});

describe("a coach's move is being sent at this moment, to a day the runner does not send", () => {
  it.each<[string, () => Promise<{ status: unknown }>]>([
    ['"send this day again"', () => resendOwnDay('a', dateOf(1))],
    ['"send to the watch"', () => pushOwnWeek('a')],
  ])('%s waits for another tap, and then leaves the session where it went', async (_door, go) => {
    vi.setSystemTime(SUNDAY);
    w.runner('a');
    const plan = w.plan(null, [1], 'new');
    const move = await withSendLock(client, 'a', [dateOf(3)], async () => {
      const meanwhile = await go();
      had(plan, 3, KEY(1));
      return meanwhile;
    });
    expect(move).toMatchObject({ busy: false, value: { status: 'send-running' } });
    expect((await go()).status).toBe('ok');
    expect([watch(), garmin.creates]).toEqual([['3 old 1'], 0]);
  });
});

describe('the only other day has passed, and the moved session is still on the watch', () => {
  it.each([
    ['nothing else on the day it left', () => [w.workout(1, 'new')]],
    ['a second one there, which has passed', () => [w.workout(1, 'new'), w.workout(1, 'new b')]],
    ['another day, which has passed', () => [w.workout(0, 'new'), w.workout(1, 'new')]],
  ])('%s: they get what is on the watch, not "nothing to send"', async (_name, list) => {
    vi.setSystemTime(new Date('2026-12-23T10:00:00Z'));
    w.runner('a');
    const plan = w.plan(null, [1], 'new');
    const workouts = normalizeWorkoutParts({ workouts: list() as never }).workouts;
    w.tables.weekly_plans[0].parsed_workouts = { workouts };
    had(plan, 5, workouts.find((x) => x.dayOfWeek === 1)!.workoutKey);
    expect((await tap()).status).toBe(200);
    expect([watch(), garmin.creates]).toEqual([['5 old 1'], 0]);
  });

  it('nothing was moved and every day has passed: still "nothing to send"', async () => {
    vi.setSystemTime(new Date('2026-12-23T10:00:00Z'));
    w.runner('a');
    w.plan(null, [0, 1], 'new');
    expect((await tap()).status).toBe(409);
    expect(garmin.creates).toBe(0);
  });
});
