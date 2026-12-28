// The weekly plan after Garmin was down: tried again by itself, behind plan_push_down_retry, and never
// with a second copy on the watch. The real sender and the real clock, on a Garmin that lives in memory.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
/** The error of each Garmin call; null = it works. `took`: Garmin created it although it answered with an error. */
const g = { create: null as string | null, took: false, schedule: null as string | null, del: null as string | null, stuck: [] as string[], exists: null as string | null, verify: null as string | null };
/** `newFirst`: watch_new_before_old. */
const flag = vi.hoisted(() => ({ on: true, asked: 0, newFirst: false }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/features/server', async (orig) => ({
  ...(await orig<object>()),
  isFeatureEnabled: async (f: string) => { if (f === 'plan_push_down_retry') flag.asked++; return (f === 'plan_push_down_retry' && flag.on) || (f === 'watch_new_before_old' && flag.newFirst); },
}));
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class extends FakeGarminClient {
    async createWorkout(o: unknown) {
      if (g.create && !g.took) throw new Error(g.create);
      const id = await super.createWorkout(o);
      if (g.create) throw new Error(g.create);
      return id;
    }
    async scheduleWorkout(id: string, date: string) { if (g.schedule) throw new Error(g.schedule); return super.scheduleWorkout(id, date); }
    async deleteWorkout(id: string) { if (g.del) throw new Error(g.del); if (g.stuck.includes(id)) throw new Error(http(503)); return super.deleteWorkout(id); }
    async workoutExists(id: string) { if (g.exists) throw new Error(g.exists); return super.workoutExists(id); }
    async verifyWorkoutOnAccount(id: string) { if (g.verify) throw new Error(g.verify); return super.verifyWorkoutOnAccount(id); }
  },
}));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
const { SEND_RUNNING_ERROR, withSendLock } = await import('@/lib/watch/send-lock');
const { pushSummary, retryPush, runScheduledPlanPublishes } = await import('@/lib/plan-builder/server');
// What the sender loads when it first needs it, seconds on a busy machine: loaded here, not out of one test's five seconds.
await Promise.all([import('@/lib/watch/changes'), import('@/lib/watch/cancelled-off'), import('@/lib/plan-builder/timed-stopped'), import('@/lib/academy/club-week-start')]);

const http = (status: number, body = '{}') => `ERROR: (${status}), x, ${body}`;
const TIMEOUT = 'timeout of 30000ms exceeded';
const line = () => w.tables.plan_push_status[0]!;
const db = () => w.client as never;
/** The coach's send, then the clock when the line says it is due. */
const send = () => retryPush(db(), 'v', ['a']);
const tick = async () => { vi.setSystemTime(Date.parse(String(line().retry_at)) + 1000); await runScheduledPlanPublishes(db(), new Date()); };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  w = watchWorld(); w.runner('a');
  Object.assign(g, { create: null, took: false, schedule: null, del: null, stuck: [], exists: null, verify: null });
  Object.assign(flag, { on: true, asked: 0, newFirst: false });
  const plan_id = w.plan(null, [4, 5], 'x');
  w.tables.weekly_plan_versions.push({ id: 'v', plan_id, state: 'published', week_start: WEEK, athlete_id: null, version: 1, body: { workouts: [w.workout(4, 'x'), w.workout(5, 'x')] }, created_at: NOW.toISOString(), published_at: NOW.toISOString() });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the switch', () => {
  it('off: a 503 is a failure that waits for a person, as before, and the workout it left is on record', async () => {
    flag.on = false; g.schedule = http(503);
    await send();
    expect(line()).toMatchObject({ state: 'failed', error_code: 'unknown', retry_at: null });
    // Refused its date, it is still in the runner's library: the id is what the next send takes it off by (C-12).
    expect(w.tables.workout_deliveries.filter((r) => r.garmin_workout_id)).toMatchObject([{ status: 'failed', garmin_workout_id: [...garmin.account.keys()][0] }]);
  });

  it('is not asked when the send works, nor for another kind of failure', async () => {
    await send();
    expect(line()).toMatchObject({ state: 'sent' });
    g.create = http(400);
    await send();
    expect(line()).toMatchObject({ state: 'failed' });
    expect(flag.asked).toBe(0);
  });
});

describe('Garmin was down', () => {
  it.each([500, 503])('creating answers %i: tried again by itself, one copy of each day', async (status) => {
    g.create = http(status);
    await send();
    expect(line()).toMatchObject({ state: 'backoff', error_code: 'garmin_down', attempts: 1 });
    g.create = null;
    await tick();
    expect(line()).toMatchObject({ state: 'sent', error_code: null, retry_at: null });
    expect(onAccount()).toHaveLength(2);
  });

  it.each([['schedule', 502], ['schedule', 504], ['verify', 503]] as const)('%s answers %i: what was created is on record, and the next try takes it off first', async (call, status) => {
    g[call] = http(status);
    await send();
    expect(line()).toMatchObject({ state: 'backoff', error_code: 'garmin_down' });
    const left = [...garmin.account.keys()];
    expect(left.length).toBeGreaterThan(0);
    expect(w.tables.workout_deliveries.map((r) => r.garmin_workout_id).filter(Boolean).sort()).toEqual(left.sort());
    g[call] = null;
    await tick();
    expect(line()).toMatchObject({ state: 'sent' });
    expect(onAccount()).toHaveLength(2);
    expect(left.some((id) => garmin.account.has(id))).toBe(false);
  });

  it('back only half way (it creates, but does not delete): nothing new goes beside what is there', async () => {
    g.verify = http(503);
    await send();
    expect(onAccount()).toHaveLength(2);
    g.verify = null; g.del = http(503);
    await tick();
    expect(line()).toMatchObject({ state: 'backoff', error_code: 'garmin_down', attempts: 2 });
    expect(onAccount()).toHaveLength(2);
    g.exists = http(503);
    await tick();
    expect(onAccount()).toHaveLength(2);
    g.del = g.exists = null;
    await tick();
    expect(line()).toMatchObject({ state: 'sent' });
    expect(onAccount()).toHaveLength(2);
  });

  it('"too many requests" in between does not lose that rule', async () => {
    g.verify = http(503);
    await send();
    g.verify = null; g.create = http(429, 'Too Many Requests');
    await tick();
    expect(line()).toMatchObject({ state: 'backoff', error_code: 'garmin_down' });
    g.create = null; g.del = http(500);
    await tick();
    expect(new Set(onAccount()).size).toBe(onAccount().length); // no day twice
    g.del = null;
    await tick();
    expect(onAccount()).toHaveLength(2);
  });

  it('gives up after a while, and then waits for a person', async () => {
    g.create = http(503);
    await send();
    for (let i = 0; i < 6; i++) await tick();
    expect(line()).toMatchObject({ state: 'failed', attempts: 7, retry_at: null });
  });
});

describe('not known if it arrived: never tried again by itself', () => {
  it.each([TIMEOUT, http(502), http(504)])('creating ends with "%s" after Garmin took it', async (error) => {
    g.create = error; g.took = true;
    await send();
    expect(line()).toMatchObject({ state: 'failed', retry_at: null });
  });

  it('a timeout anywhere else', async () => {
    g.schedule = TIMEOUT;
    await send();
    expect(line()).toMatchObject({ state: 'failed', retry_at: null });
  });

  it('a workout whose record could not be written', async () => {
    g.schedule = http(503);
    const from = w.client.from.bind(w.client);
    w.client.from = ((t: string) => {
      const q = from(t);
      if (t !== 'workout_deliveries') return q;
      const insert = q.insert.bind(q);
      q.insert = (r: { garmin_workout_id?: string }) => (r.garmin_workout_id ? Promise.resolve({ data: null, error: { message: 'down' } }) : insert(r));
      return q;
    }) as never;
    await send();
    expect(line()).toMatchObject({ state: 'failed', retry_at: null });
  });

  it('a refused connection of the runner, which Garmin also answers with a 500', async () => {
    g.create = http(500, '{"message":"ClientAuthorizationException"}');
    await send();
    expect(line().state).not.toBe('backoff');
  });
});

describe('a try that fails for another reason keeps the rule: no second copy beside the first', () => {
  const noDayTwice = () => expect(new Set(onAccount()).size).toBe(onAccount().length);
  /** Garmin was down after it took the week: both workouts are on the watch and on record. */
  const downWithBoth = async () => { g.verify = http(503); await send(); g.verify = null; expect(onAccount()).toHaveLength(2); };
  /** Our own read of what is on the watch fails while `reads.fail`. */
  const reads = { fail: false };
  const failingReads = () => {
    reads.fail = false;
    const from = w.client.from.bind(w.client);
    w.client.from = ((t: string) => {
      const q = from(t);
      if (t !== 'workout_deliveries' || !reads.fail) return q;
      const select = q.select.bind(q);
      q.select = ((...a: Parameters<typeof select>) => {
        const s = select(...a);
        s.then = ((ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'down' } }).then(ok, no)) as never;
        return s;
      }) as never;
      return q;
    }) as never;
  };

  it('our own read fails at try 4 and later: still tried again by itself', async () => {
    failingReads();
    await downWithBoth();
    g.del = http(503);
    await tick(); await tick();
    g.del = null; reads.fail = true;
    for (const attempts of [4, 5, 6]) {
      await tick();
      expect(line()).toMatchObject({ state: 'backoff', error_code: 'garmin_down', attempts });
    }
    expect(onAccount()).toHaveLength(2);
    reads.fail = false;
    await tick();
    expect(line()).toMatchObject({ state: 'sent', error_code: null, attempts: 7 });
    expect(onAccount()).toHaveLength(2);
    noDayTwice();
  });

  it('our own read fails with Garmin never down: four tries, as before', async () => {
    failingReads();
    reads.fail = true;
    await send();
    for (let i = 0; i < 3; i++) await tick();
    expect(line()).toMatchObject({ state: 'failed', error_code: 'not_read', attempts: 4, retry_at: null });
  });

  it('after the last automatic try the coach sends again and Garmin still does not delete', async () => {
    await downWithBoth();
    g.del = http(503);
    for (let i = 0; i < 6; i++) await tick();
    expect(line()).toMatchObject({ state: 'failed', error_code: 'garmin_down', attempts: 7, retry_at: null });
    await send();
    expect(line()).toMatchObject({ state: 'failed', error_code: 'garmin_down', retry_at: null });
    expect(onAccount()).toHaveLength(2);
    noDayTwice();
    g.del = null;
    await send();
    expect(line()).toMatchObject({ state: 'sent', error_code: null });
    expect(onAccount()).toHaveLength(2);
  });

  it('a try that ended after it had changed the watch: the coach\'s next press adds nothing beside', async () => {
    await downWithBoth();
    g.verify = TIMEOUT;
    await tick();
    expect(line()).toMatchObject({ state: 'failed', error_code: 'garmin_down', retry_at: null });
    g.verify = null; g.del = http(503);
    await send();
    expect(onAccount()).toHaveLength(2);
    noDayTwice();
  });

  it('the runner has to connect Garmin again: the coach reads that, and the rule stays', async () => {
    await downWithBoth();
    g.verify = 'ERROR: (401), Unauthorized';
    const summary = await (async () => { await tick(); return pushSummary(db(), 'v'); })();
    expect(line()).toMatchObject({ state: 'reconnect', error_code: 'garmin_down' });
    expect(summary.athletes[0]).toMatchObject({ state: 'reconnect', errorCode: 'auth_expired' });
    g.verify = null; g.del = http(503);
    await send();
    expect(onAccount()).toHaveLength(2);
    noDayTwice();
  });
});

describe('a trainee\'s session that moved to another day', () => {
  it('its earlier copy can\'t be taken off: the new day keeps the club\'s workout until the next try', async () => {
    Object.assign(w.tables.athletes[0]!, { is_academy: true });
    const own = w.plan('a', [5], 'אישי');
    const moved = { ...w.workout(5, 'אישי'), originalKey: 'day-4-part-1-single' };
    w.tables.weekly_plan_versions.push({ id: 'own', plan_id: own, state: 'published', week_start: WEEK, athlete_id: 'a', version: 1, body: { workouts: [moved] }, created_at: NOW.toISOString(), published_at: NOW.toISOString() });
    w.delivery('a', own, 4);
    w.delivery('a', String(w.tables.weekly_plan_versions[0]!.plan_id), 5);
    const before = onAccount();
    g.stuck = w.tables.workout_deliveries.filter((r) => r.plan_id === own).map((r) => String(r.garmin_workout_id));
    w.tables.plan_push_status.push({ athlete_id: 'a', version_id: 'own', state: 'backoff', error_code: 'garmin_down', error: null, attempts: 1, retry_at: NOW.toISOString(), updated_at: NOW.toISOString() });
    await tick();
    expect(line()).toMatchObject({ state: 'backoff', error_code: 'garmin_down', attempts: 2 });
    expect(onAccount()).toEqual(before);
    g.stuck = [];
    await tick();
    expect(line()).toMatchObject({ state: 'sent' });
    expect(onAccount()).toHaveLength(1);
    expect(onAccount()[0]).toMatch(/^2026-12-25 .*אישי/);
  });
});

// watch_new_before_old (watchNewBeforeOld.test.ts has the order itself): an earlier copy that can't be taken off keeps the line waiting.
describe('the new one first, and who is tried again', () => {
  const body = (name: string) => { w.tables.weekly_plan_versions[0]!.body = { workouts: [w.workout(4, name), w.workout(5, name)] }; };
  beforeEach(async () => {
    flag.newFirst = true;
    await send();
    expect(line()).toMatchObject({ state: 'sent' });
    // The week changed, and Garmin was down when it was sent.
    body('y'); g.create = http(503);
    await send();
    expect(line()).toMatchObject({ state: 'backoff', error_code: 'garmin_down' });
    g.create = null;
  });

  it('a limited number of times, never as sent, with nothing beside it and no copies piling up; then a press finishes it', async () => {
    flag.on = false; g.del = http(400);
    let tries = 0;
    while (line().state === 'backoff' && tries++ < 20) {
      await tick();
      expect(onAccount().filter((x) => x.startsWith('2026'))).toEqual(['2026-12-24 x', '2026-12-25 x']);
      expect(garmin.account.size).toBeLessThanOrEqual(3);
    }
    expect(line()).toMatchObject({ state: 'failed', error_code: 'garmin_down', attempts: 7 });
    g.del = null;
    await send();
    expect(line()).toMatchObject({ state: 'sent', error_code: null });
    expect(onAccount()).toEqual(['2026-12-24 y', '2026-12-25 y']);
  });
  it('the day that is done is not done again', async () => {
    const stuck = w.tables.workout_deliveries.find((r) => r.workout_date === '2026-12-25' && r.status === 'success')!.garmin_workout_id as string;
    g.stuck = [stuck];
    await tick();
    expect(line()).toMatchObject({ state: 'backoff' });
    const thursday = [...garmin.account.entries()].find(([, x]) => x.date === '2026-12-24')![0];
    g.stuck = [];
    await tick();
    expect(line()).toMatchObject({ state: 'sent' });
    expect(onAccount()).toEqual(['2026-12-24 y', '2026-12-25 y']);
    expect(garmin.account.has(thursday)).toBe(true);
  });
  it('after "too many requests" the clock leaves the finished day; the coach\'s own press puts back what the runner took off the calendar', async () => {
    await tick();
    body('z');
    const fri = vi.spyOn(FakeGarminClient.prototype, 'scheduleWorkout').mockImplementation(async (id: string, date: string) => {
      if (date === '2026-12-25') throw new Error(http(429));
      garmin.account.get(id)!.date = date;
    });
    await send();
    expect(line()).toMatchObject({ state: 'backoff' });
    const thursday = [...garmin.account.entries()].find(([, x]) => x.name === 'z' && x.date === '2026-12-24')![0];
    fri.mockRestore();
    await tick();
    expect(line()).toMatchObject({ state: 'sent' });
    expect(onAccount()).toEqual(['2026-12-24 z', '2026-12-25 z']);
    expect(garmin.account.has(thursday)).toBe(true);
    garmin.account.get(thursday)!.date = '';
    await send();
    expect(onAccount()).toEqual(['2026-12-24 z', '2026-12-25 z']);
    expect(garmin.account.has(thursday)).toBe(false);
  });
});

// The runner took Thursday off the calendar (it stays in the library), and the coach presses "send again". What stops the press
// before Thursday must not let the clock take the copy in the library for a day that is done.
describe('a press that stopped before it put a day back', () => {
  const later = () => vi.setSystemTime(Date.now() + 60_000);
  const week = ['2026-12-24 x', '2026-12-25 x'];
  const idOn = (date: string) => [...garmin.account.entries()].find(([, x]) => x.date === date)![0];
  beforeEach(async () => {
    flag.newFirst = true;
    await send();
    expect(onAccount()).toEqual(week);
    garmin.account.get(idOn('2026-12-24'))!.date = '';
    later();
  });
  const back = async () => {
    expect(line()).toMatchObject({ state: 'backoff' });
    expect(onAccount()).toContain(' x');
    await tick();
    expect(line()).toMatchObject({ state: 'sent', error: null });
    expect(onAccount()).toEqual(week);
  };

  it('a 429 on its first create', async () => {
    g.create = http(429);
    await send();
    g.create = null;
    await back();
  });
  it('another send is running, also after an older failure', async () => {
    w.tables.workout_deliveries.push({ id: 'old', athlete_id: 'a', plan_id: w.tables.weekly_plan_versions[0]!.plan_id, workout_date: '2026-12-26', workout_key: null, workout_data: {}, garmin_workout_id: null, status: 'failed', error_message: http(429), created_at: NOW.toISOString() });
    await withSendLock(db(), 'a', ['2026-12-24', '2026-12-25'], send);
    expect(line()).toMatchObject({ error: SEND_RUNNING_ERROR });
    await back();
  });
  it('what is on the watch could not be read', async () => {
    const from = w.client.from.bind(w.client);
    const spy = vi.spyOn(w.client, 'from').mockImplementation(((t: string) => {
      const q = from(t);
      if (t === 'weekly_plans') q.select = (() => ({ eq: async () => ({ data: null, error: { message: 'x' } }) })) as never;
      return q;
    }) as never);
    await send();
    spy.mockRestore();
    expect(line()).toMatchObject({ error_code: 'not_read' });
    await back();
  });
  it('the press did Thursday and stopped at Friday: the clock leaves Thursday alone, however many tries and whatever stops them', async () => {
    const stop = vi.spyOn(FakeGarminClient.prototype, 'scheduleWorkout').mockImplementation(async (id: string, date: string) => {
      if (date === '2026-12-25') throw new Error(http(429));
      garmin.account.get(id)!.date = date;
    });
    await send();
    const thursday = idOn('2026-12-24');
    await tick();
    vi.setSystemTime(Date.parse(String(line().retry_at)) + 1000);
    await withSendLock(db(), 'a', ['2026-12-24', '2026-12-25'], () => runScheduledPlanPublishes(db(), new Date()));
    expect(line()).toMatchObject({ state: 'backoff', attempts: 4, error: expect.stringContaining(SEND_RUNNING_ERROR) });
    expect((await pushSummary(db(), 'v')).athletes[0]).toMatchObject({ state: 'backoff', errorCode: 'send_running' });
    stop.mockRestore();
    await tick();
    expect(line()).toMatchObject({ state: 'sent', error: null });
    expect([idOn('2026-12-24'), onAccount()]).toEqual([thursday, week]);
  });
  it('switch off: nothing is added to the line', async () => {
    flag.newFirst = false; g.create = http(429);
    await send();
    expect(line()).toMatchObject({ state: 'backoff', error: http(429) });
  });
});
