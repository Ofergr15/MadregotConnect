// A week's send that was killed in the middle: the coach's list says it was cut off, and the coach's "send again" leaves one
// workout a day. The real sender and the coach's route, on a Garmin and a database in memory. Synthetic people only.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
const notifyAthlete = vi.hoisted(() => vi.fn());
const notifyStaff = vi.hoisted(() => vi.fn());
/** Where the running send dies: before a workout gets its date, or before what was sent is read back. */
const dies = { at: null as null | 'date' | 'read' };
const never = () => new Promise<never>(() => {});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class extends FakeGarminClient {
    async scheduleWorkout(id: string, date: string) { return dies.at === 'date' ? never() : super.scheduleWorkout(id, date); }
    async verifyWorkoutOnAccount(id: string) { return dies.at === 'read' ? never() : super.verifyWorkoutOnAccount(id); }
  },
}));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete, notifyAthletes: vi.fn() }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/auth-session', () => ({ requireSession: async () => ({ ok: true, user: { isStaff: true, name: 'coach', athleteId: 'coach' } }), authError: () => new Response(null, { status: 401 }) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => false }));

const { INTERRUPTED, STALE_MS } = await import('@/lib/day-session/watch-status');
const { SEND_LOCK_TTL_SEC } = await import('@/lib/watch/send-lock');
const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');
const { planWatchStatus } = await import('@/lib/plans/watch-status');
const { POST } = await import('@/app/api/garmin/push-workouts/route');

const rows = () => w.tables.workout_deliveries;
const status = async (id: string) => (await planWatchStatus(id, WEEK)).runners[0];
/** The send starts and never comes back. The lock is not in it: the leases in memory don't end by themselves, and it is asked about below. */
const killed = async (planId: string, days: number[], at: 'date' | 'read') => {
  dies.at = at;
  void pushWeekToAthlete({ supabase: w.client as never, athlete: w.tables.athletes[0] as never, plannedWorkouts: days.map((d) => w.workout(d, 'חצי')) as never, weekStartDate: WEEK, planId, paceTarget: false, cleanDayOnce: true, lockHeld: true });
  const want = at === 'date' ? 1 : days.length;
  await vi.waitFor(() => expect(rows().filter((r) => r.status === 'pending')).toHaveLength(want));
  await new Promise((r) => setTimeout(r, 20));
  dies.at = null;
};
const again = async (planId: string, days: number[]) => {
  const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ planId, weekStartDate: WEEK, resend: true, wholeWeek: false, batches: [{ athleteIds: ['a'], workouts: days.map((d) => w.workout(d, 'שלם')) }] }) }) as never);
  return { status: res.status, body: await res.json() };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  w = watchWorld(); w.runner('a'); dies.at = null;
  notifyAthlete.mockClear(); notifyStaff.mockClear();
});
afterEach(() => vi.useRealTimers());

describe('the message of a send', () => {
  it.each([[true, 1], [false, 0]])('whoever sends says it may go: %s', async (may, times) => {
    const planId = w.plan(null, [4], 'מועדון');
    const r = await pushWeekToAthlete({ supabase: w.client as never, athlete: w.tables.athletes[0] as never, plannedWorkouts: [w.workout(4, 'חצי')] as never, weekStartDate: WEEK, planId, paceTarget: false, mayTell: async () => may } as never);
    expect([r.status, notifyAthlete.mock.calls.length]).toEqual(['success', times]);
  });
});

describe('the limit', () => {
  it('no send can still be running then: every route ends before, and the lock of a dead one has ended too', () => {
    const files = execFileSync('grep', ['-rlE', 'maxDuration = [0-9]+', 'src/app/api', '--include=route.ts'], { encoding: 'utf8' }).trim().split('\n');
    const longest = Math.max(...files.map((f) => Number(/maxDuration = (\d+)/.exec(readFileSync(f, 'utf8'))![1])));
    expect(longest * 1000).toBeLessThan(STALE_MS);
    expect(SEND_LOCK_TTL_SEC * 1000).toBeLessThanOrEqual(STALE_MS);
  });

  it("goes by each workout's own row, not by the start of the send", async () => {
    const id = w.plan(null, [4, 5], 'מועדון');
    const create = FakeGarminClient.prototype.createWorkout;
    const slow = vi.spyOn(FakeGarminClient.prototype, 'createWorkout').mockImplementation(async function (this: FakeGarminClient, x: unknown) { vi.setSystemTime(Date.now() + 120_000); return create.call(this, x); });
    await killed(id, [4, 5], 'read');
    slow.mockRestore();
    expect(rows().map((r) => Math.round((Date.parse(String(r.created_at)) - NOW.getTime()) / 60_000))).toEqual([2, 4]);
    expect(await status(id)).toMatchObject({ state: 'sending' });
  });
});

describe('a send that was killed', () => {
  it('is on its way up to the limit and cut off after it. Only the reading: no row, no workout and no notice changes', async () => {
    const id = w.plan(null, [4, 5], 'מועדון');
    await killed(id, [4, 5], 'read');
    const before = JSON.stringify([rows(), [...garmin.account]]);
    vi.setSystemTime(NOW.getTime() + STALE_MS);
    expect(await status(id)).toMatchObject({ state: 'sending', error: null });
    vi.setSystemTime(NOW.getTime() + STALE_MS + 1000);
    expect(await status(id)).toMatchObject({ state: 'failed', error: INTERRUPTED, ok: 0, total: 2 });
    expect(JSON.stringify([rows(), [...garmin.account]])).toBe(before);
    expect(notifyAthlete).not.toHaveBeenCalled();
    expect(notifyStaff).not.toHaveBeenCalled();
  });

  describe.each([['the earlier one off first (as today)', false], ['the new one first (watch_new_before_old)', true]])('sent again by the coach, %s', (_n, newFirst) => {
    beforeEach(() => { if (newFirst) w.tables.feature_enablements = [{ feature: 'watch_new_before_old', scope_type: 'athlete', scope_id: 'a', enabled: true }]; });

    it.each([['before it was read back', 'read'], ['before a workout got its date', 'date']] as const)('killed %s: one workout a day, and nothing of the half send stays', async (_k, at) => {
      const id = w.plan(null, [4, 5], 'מועדון');
      await killed(id, [4, 5], at);
      vi.setSystemTime(NOW.getTime() + STALE_MS + 1000);
      const r = await again(id, [4, 5]);
      expect(r.status).toBe(200);
      expect(onAccount()).toEqual([`${dateOf(4)} שלם`, `${dateOf(5)} שלם`]);
      expect(rows().map((x) => x.status)).toEqual(['success', 'success']);
      expect(await status(id)).toMatchObject({ state: 'ok', error: null, ok: 2, total: 2 });
    });

    it('killed while an earlier version stood there: one workout as well', async () => {
      const id = w.plan(null, [4], 'מועדון');
      w.delivery('a', id, 4);
      await killed(id, [4], 'read');
      vi.setSystemTime(NOW.getTime() + STALE_MS + 1000);
      await again(id, [4]);
      expect(onAccount()).toEqual([`${dateOf(4)} שלם`]);
      expect(rows()).toHaveLength(1);
    });
  });
});

/** A day with a workout in the morning and one in the evening, as the week is stored and sent. */
const two = (name: string) => [
  { ...w.workout(4, `בוקר ${name}`), workoutKey: 'day-4-part-1-morning', partIndex: 1, partKind: 'morning' },
  { ...w.workout(4, `ערב ${name}`), workoutKey: 'day-4-part-2-evening', partIndex: 2, partKind: 'evening' },
];
const doubleWeek = () => w.plan(null, [], 'מועדון', { parsed_workouts: { workouts: [...two('שלם'), w.workout(5, 'שלם')] } });
const sendTo = (planId: string, workouts: unknown[]) => pushWeekToAthlete({ supabase: w.client as never, athlete: w.tables.athletes[0] as never, plannedWorkouts: workouts as never, weekStartDate: WEEK, planId, paceTarget: false, cleanDayOnce: true, lockHeld: true });
const resend = async (planId: string, workouts: unknown[]) => (await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ planId, weekStartDate: WEEK, resend: true, wholeWeek: false, batches: [{ athleteIds: ['a'], workouts }] }) }) as never)).status;
/** A send of the evening alone may clear the whole day: then an earlier morning is put there, with its row and on the account. */
const morningStands = (planId: string) => {
  if (!rows().some((r) => r.workout_key === 'day-4-part-1-morning' && r.status === 'success')) w.delivery('a', planId, 4, { workout_key: 'day-4-part-1-morning' });
};
const WHOLE = () => [`${dateOf(4)} בוקר שלם`, `${dateOf(4)} ערב שלם`, `${dateOf(5)} שלם`];

describe.each([['the earlier one off first', false], ['the new one first', true]])('what the coach is now offered to send again (%s)', (_n, newFirst) => {
  beforeEach(() => { if (newFirst) w.tables.feature_enablements = [{ feature: 'watch_new_before_old', scope_type: 'athlete', scope_id: 'a', enabled: true }]; });

  it.each(['read', 'date'] as const)('the evening was cut off (%s) beside a morning that arrived: the day failed, and sent again there is one of each', async (at) => {
    const id = doubleWeek();
    await sendTo(id, [two('שלם')[0], w.workout(5, 'שלם')]);
    dies.at = at;
    void sendTo(id, [two('חצי')[1]]);
    await vi.waitFor(() => expect(rows().filter((r) => r.status === 'pending')).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    dies.at = null;
    morningStands(id);
    vi.setSystemTime(NOW.getTime() + STALE_MS + 1000);
    expect(await status(id)).toMatchObject({ state: 'failed', error: INTERRUPTED });
    expect((await status(id)).days[4]).toBe('failed');
    expect(await resend(id, [...two('שלם'), w.workout(5, 'שלם')])).toBe(200);
    expect(onAccount()).toEqual(WHOLE());
    expect(await status(id)).toMatchObject({ state: 'ok', ok: 2, total: 2, error: null });
  });

  it('Garmin refused the evening, and another day arrived since: the day still failed, and sent again there is one of each', async () => {
    const id = doubleWeek();
    await sendTo(id, two('שלם').slice(0, 1));
    // Refused at its date: the workout is in the library, on no day.
    const schedule = vi.spyOn(FakeGarminClient.prototype, 'scheduleWorkout').mockRejectedValueOnce(new Error('ERROR: (503)'));
    vi.setSystemTime(NOW.getTime() + 1000);
    expect((await sendTo(id, [two('שלם')[1]])).status).toBe('failed');
    schedule.mockRestore();
    morningStands(id);
    vi.setSystemTime(NOW.getTime() + 2000);
    expect((await sendTo(id, [w.workout(5, 'שלם')])).status).toBe('success');
    const s = await status(id);
    expect(s).toMatchObject({ state: 'failed', error: 'ERROR: (503)' });
    expect(s.days.slice(4, 6)).toEqual(['failed', 'ok']);
    expect(await resend(id, [...two('שלם'), w.workout(5, 'שלם')])).toBe(200);
    expect(onAccount()).toEqual(WHOLE());
    expect((await status(id)).state).toBe('ok');
  });

  it('killed between two days: the day it did not come to is named, nothing more is offered, and the week sent again has one of each', async () => {
    const id = w.plan(null, [4, 5], 'מועדון');
    await sendTo(id, [w.workout(4, 'שלם')]);
    expect(await status(id)).toMatchObject({ state: 'ok', ok: 1, total: 1, missing: [5] });
    expect((await again(id, [4, 5])).status).toBe(200);
    expect(onAccount()).toEqual([`${dateOf(4)} שלם`, `${dateOf(5)} שלם`]);
    expect('missing' in (await status(id))).toBe(false);
  });

  it('cut off on a day that is over by now: the days ahead are offered, and then the week is right with that day named', async () => {
    const id = w.plan(null, [3, 4, 5], 'מועדון');
    await killed(id, [3], 'read');
    const lost = onAccount();
    vi.setSystemTime(new Date('2026-12-24T12:30:00Z')); // Thursday, 14:30 in Israel: Wednesday is over everywhere
    expect(await status(id)).toMatchObject({ state: 'failed', error: INTERRUPTED, passedFailed: [3], missing: [4, 5] });
    expect((await again(id, [3, 4, 5])).status).toBe(200);
    expect(onAccount()).toEqual([...lost, `${dateOf(4)} שלם`, `${dateOf(5)} שלם`]);
    expect(await status(id)).toMatchObject({ state: 'ok', error: null, ok: 2, total: 2, passedFailed: [3] });
  });

  it('yesterday, while a send still takes it: it decides, and sending again puts it right', async () => {
    const id = w.plan(null, [3, 4], 'מועדון');
    await killed(id, [3, 4], 'read');
    vi.setSystemTime(new Date('2026-12-24T11:30:00Z')); // Thursday, 13:30 in Israel
    expect(await status(id)).toMatchObject({ state: 'failed', ok: 0, total: 2 });
    expect('passedFailed' in (await status(id))).toBe(false);
    await again(id, [3, 4]);
    expect(onAccount()).toEqual([`${dateOf(3)} שלם`, `${dateOf(4)} שלם`]);
    expect(await status(id)).toMatchObject({ state: 'ok', ok: 2, total: 2 });
  });
});

describe('a day with no workout of the club on purpose is not called missing', () => {
  const missing = async (id: string) => (await status(id)).missing;
  const record = (o: Record<string, unknown>) => { w.tables.app_settings = [{ key: 'week_watch_results', updated_at: '', value: JSON.stringify({ [WEEK]: { at: '', by: 'coach', runners: {}, ...o } }) }]; };
  it('left out by the coach, only some days sent, a week of their own, or no club week', async () => {
    const id = w.plan(null, [4, 5], 'מועדון');
    w.delivery('a', id, 4);
    expect(await missing(id)).toEqual([5]);
    record({ off: { a: ['day-5-part-1-single'] } });
    expect(await missing(id)).toBeUndefined();
    record({ days: { a: { 4: { ok: true, at: '', run: 'r' } } } });
    expect(await missing(id)).toBeUndefined();
    w.tables.app_settings = [];
    Object.assign(w.tables.athletes[0], { is_youth: true });
    expect(await missing(id)).toBeUndefined();
    Object.assign(w.tables.athletes[0], { is_youth: false });
    w.plan('a', [5], 'אישי');
    expect(await missing(id)).toBeUndefined();
  });
  it('and when that was not read, nothing is called missing and the rest is answered', async () => {
    const id = w.plan(null, [4, 5], 'מועדון');
    w.delivery('a', id, 4);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    w.tables.app_settings = undefined as never;
    const from = w.client.from.bind(w.client);
    w.client.from = ((t: string) => from(t === 'app_settings' ? 'not_readable' : t)) as never;
    expect(await status(id)).toMatchObject({ state: 'ok', ok: 1, total: 1 });
    expect(await missing(id)).toBeUndefined();
  });
});

describe('a note of a failed send of the day, and a workout that is not there', () => {
  const setUp = () => {
    const id = doubleWeek();
    w.delivery('a', id, 4, { workout_key: 'day-4-part-1-morning' });
    w.delivery('a', id, 4, { workout_key: null, workout_data: {}, garmin_workout_id: null, status: 'failed', error_message: '503', created_at: '2026-12-19T11:00:00Z' });
    w.delivery('a', id, 5, { created_at: '2026-12-19T12:00:00Z' });
    return id;
  };
  it('failed when it was to be there; not when the coach left it out', async () => {
    const id = setUp();
    expect(await status(id)).toMatchObject({ state: 'failed', error: '503' });
    w.tables.app_settings = [{ key: 'week_watch_results', updated_at: '', value: JSON.stringify({ [WEEK]: { at: '', by: 'coach', runners: {}, off: { a: ['day-4-part-2-evening'] } } }) }];
    expect(await status(id)).toMatchObject({ state: 'ok', ok: 2, total: 2, error: null });
  });
  it('and when what was left out was not read, the note says nothing', async () => {
    const id = setUp();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const from = w.client.from.bind(w.client);
    w.client.from = ((t: string) => from(t === 'app_settings' ? 'not_readable' : t)) as never;
    expect(await status(id)).toMatchObject({ state: 'ok', ok: 2, total: 2, error: null });
  });
});
