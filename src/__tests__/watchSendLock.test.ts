// One send at a time per runner and day (lib/watch/send-lock.ts), over the real Garmin door,
// the Apple one and the day session, on an in-memory database. Synthetic people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

// A send skips the days that have passed (lib/garmin/push-week.ts): these stand in the week they send.
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T08:00:00Z'), shouldAdvanceTime: true });

const garmin = vi.hoisted(() => ({ account: new Map<string, string>(), next: 1, gate: null as Promise<void> | null, creates: 0 }));
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class {
    async createWorkout() { garmin.creates++; if (garmin.gate) await garmin.gate; return `w${garmin.next++}`; }
    async scheduleWorkout(id: string, date: string) { garmin.account.set(id, date); }
    async deleteWorkout(id: string) { garmin.account.delete(id); }
    async verifyWorkoutOnAccount(id: string) { if (!garmin.account.has(id)) throw new Error('not on account'); }
  },
}));
vi.mock('@/lib/garmin/converter', () => ({ convertToGarminWorkout: () => ({}) }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: async () => {} }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn() }));

const RUNNER = 'runner-1';
const mem = createMemoryDb({
  schema: {
    athletes: ['id', 'name', 'email', 'extra_roles', 'is_super_user', 'garmin_auth', 'group_id', 'status', 'approved', 'role', 'is_academy', 'coach_id', 'max_hr_bpm'],
    groups: ['id', 'pace_profile', 'coach_id'],
    weekly_plans: ['id', 'athlete_id', 'week_start_date', 'status', 'parsed_workouts'],
    workout_deliveries: ['id', 'plan_id', 'athlete_id', 'workout_date', 'workout_data', 'garmin_workout_id', 'workout_key', 'status', 'error_message', 'provider', 'device_confirmed_at', 'superseded_at', 'created_at', 'provider_plan_id'],
  },
  defaults: { workout_deliveries: () => ({ id: `d${++rows}`, created_at: new Date(Date.now() + rows).toISOString() }) },
});
let rows = 0;
/** Migration 355's two functions, or a database without them. */
const leases = new Map<string, { holder: string; until: number }>();
let rpcMode: 'ok' | 'missing' | 'throws' = 'ok';
const rpc = async (fn: string, a: { p_name: string; p_holder: string; p_ttl_seconds: number }) => {
  if (rpcMode === 'throws') throw new Error('down');
  if (rpcMode === 'missing') return { data: null, error: { code: '42883' } };
  const l = leases.get(a.p_name);
  if (fn === 'cron_lock_release') { if (l?.holder === a.p_holder) leases.delete(a.p_name); return { data: true, error: null }; }
  if (l && l.until > Date.now()) return { data: false, error: null };
  leases.set(a.p_name, { holder: a.p_holder, until: Date.now() + a.p_ttl_seconds * 1000 });
  return { data: true, error: null };
};
/** The day's rows cannot be read (the reads that list them; writes and single rows still work). */
let dayUnreadable = false;
const from = (t: string) => {
  const q = (mem.client as unknown as { from: (t: string) => { select: (c: string) => unknown } }).from(t);
  if (t !== 'workout_deliveries') return q;
  const select = q.select.bind(q);
  q.select = (cols: string) => {
    if (!dayUnreadable || !cols.includes('workout_key, created_at')) return select(cols);
    const bad: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok) };
    for (const m of ['is', 'eq', 'or', 'in']) bad[m] = () => bad;
    return bad;
  };
  return q;
};
const db = { ...mem.client, from, rpc } as never;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));

const { withSendLock, SEND_LOCK_TTL_SEC } = await import('@/lib/watch/send-lock');
const { SEND_RUNNING_MESSAGE } = await import('@/lib/watch/send-words');
const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');
const { classifyPushError } = await import('@/lib/plan-builder/push-status');
const { reasonText } = await import('@/lib/day-session/watch-status');

const WEEK = '2026-12-20';
const workout = (dayOfWeek: number) => ({ dayOfWeek, name: 'קל', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 1000, targetType: 'no_target' }], workoutKey: `day-${dayOfWeek}` });
const send = (days: number[], over: Record<string, unknown> = {}) => pushWeekToAthlete({
  supabase: db, athlete: { id: RUNNER, name: 'א', garmin_auth: {} }, plannedWorkouts: days.map(workout) as never,
  weekStartDate: WEEK, planId: 'p1', paceTarget: false, notify: false, cleanDayOnce: true, ...over,
});
/** Garmin does not answer until `open()`. */
const hold = () => { let open!: () => void; garmin.gate = new Promise((r) => { open = r; }); return () => { garmin.gate = null; open(); }; };
const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 2)); expect(ok()).toBe(true); };

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpcMode = 'ok'; leases.clear(); dayUnreadable = false;
  garmin.account.clear(); garmin.gate = null; garmin.creates = 0;
  for (const t of Object.values(mem.tables)) t.length = 0;
  mem.tables.athletes.push({ id: RUNNER, name: 'א', garmin_auth: { t: 1 }, status: 'active', approved: true, role: 'runner', group_id: null });
  mem.tables.weekly_plans.push({ id: 'p1', athlete_id: RUNNER, week_start_date: WEEK });
});

describe('the lock', () => {
  const D = ['2026-12-21', '2026-12-22'];

  it.each(['ok', 'missing', 'throws'] as const)('a second send of the same day is refused, another day or runner is not (database lock: %s)', async (mode) => {
    rpcMode = mode;
    let done!: () => void;
    const first = withSendLock(db, 'a', D, () => new Promise<string>((r) => { done = () => r('x'); }));
    await until(() => !!done);
    const job = vi.fn(async () => 1);
    expect(await withSendLock(db, 'a', ['2026-12-22', '2026-12-23'], job)).toEqual({ busy: true });
    expect(job).not.toHaveBeenCalled();
    expect(await withSendLock(db, 'a', ['2026-12-23'], job)).toEqual({ busy: false, value: 1 });
    expect(await withSendLock(db, 'b', D, job)).toEqual({ busy: false, value: 1 });
    done();
    expect(await first).toEqual({ busy: false, value: 'x' });
    expect(await withSendLock(db, 'a', D, job)).toEqual({ busy: false, value: 1 });
    expect(leases.size).toBe(0);
  });

  it('another server instance holding one of the days: refused, and the days taken meanwhile are given back', async () => {
    leases.set('watch-send:a:2026-12-22', { holder: 'elsewhere', until: Date.now() + 60_000 });
    expect(await withSendLock(db, 'a', D, async () => 1)).toEqual({ busy: true });
    expect([...leases.keys()]).toEqual(['watch-send:a:2026-12-22']);
    expect(leases.get('watch-send:a:2026-12-22')!.holder).toBe('elsewhere');
  });

  it('a send that died frees itself, and one that threw at once', async () => {
    leases.set('watch-send:a:2026-12-21', { holder: 'dead', until: Date.now() - 1 });
    expect(await withSendLock(db, 'a', D, async () => 1)).toEqual({ busy: false, value: 1 });
    await expect(withSendLock(db, 'a', D, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(leases.size).toBe(0);
    expect(await withSendLock(db, 'a', D, async () => 2)).toEqual({ busy: false, value: 2 });
  });

  it('this process forgets a send that never came back, after the same time', async () => {
    rpcMode = 'missing';
    const real = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(real);
    void withSendLock(db, 'stuck', D, () => new Promise(() => {}));
    await new Promise((r) => setTimeout(r, 5));
    expect(await withSendLock(db, 'stuck', D, async () => 1)).toEqual({ busy: true });
    now.mockReturnValue(real + SEND_LOCK_TTL_SEC * 1000 + 1);
    expect(await withSendLock(db, 'stuck', D, async () => 1)).toEqual({ busy: false, value: 1 });
    now.mockRestore();
  });

  it('waits its turn when asked to', async () => {
    let done!: () => void;
    const first = withSendLock(db, 'a', D, () => new Promise<void>((r) => { done = r; }));
    await until(() => !!done);
    const second = withSendLock(db, 'a', D, async () => 2, { waitMs: 2000, stepMs: 2 });
    done(); await first;
    expect(await second).toEqual({ busy: false, value: 2 });
  });

  it('lasts longer than the longest route that sends', () => expect(SEND_LOCK_TTL_SEC).toBeGreaterThan(300));
});

describe('the Garmin door', () => {
  it('two taps at once: one copy on the watch, and nothing recorded for the refused one', async () => {
    const open = hold();
    const first = send([1]);
    await until(() => garmin.creates === 1);
    const second = await send([1]);
    expect(second).toMatchObject({ status: 'failed', busy: true });
    open();
    expect(await first).toMatchObject({ status: 'success' });
    expect([...garmin.account.values()]).toEqual(['2026-12-21']);
    expect(mem.tables.workout_deliveries.map((r) => r.status)).toEqual(['success']);
    // And afterwards a third replaces it, as always.
    expect((await send([1])).status).toBe('success');
    expect(garmin.account.size).toBe(1);
  });

  it('a session taken off the week holds the whole week', async () => {
    leases.set(`watch-send:${RUNNER}:2026-12-26`, { holder: 'elsewhere', until: Date.now() + 60_000 });
    expect(await send([1])).toMatchObject({ status: 'success' });
    expect(await send([1], { removedKeys: ['day-6'] })).toMatchObject({ busy: true });
  });

  it('a caller that already holds the days is not refused by its own lock', async () => {
    const out = await withSendLock(db, RUNNER, ['2026-12-21'], () => send([1], { lockHeld: true }));
    expect(out).toMatchObject({ busy: false, value: { status: 'success' } });
  });
});

describe('the day session', () => {
  it('two sends at once end with one copy and no row left in the queue', async () => {
    const { startDaySessionSend } = await import('@/lib/day-session/watch');
    const session = { date: '2026-12-24', title: 'אימון', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 1000, targetType: 'no_target' }] } as never;
    const open = hold();
    const a = await startDaySessionSend(session, [RUNNER], null);
    await until(() => garmin.creates === 1);
    const b = await startDaySessionSend(session, [RUNNER], null);
    open();
    await Promise.all([a.work, b.work]);
    expect([...garmin.account.values()]).toEqual(['2026-12-24']);
    expect(mem.tables.workout_deliveries).toHaveLength(1);
    expect(mem.tables.workout_deliveries[0]).toMatchObject({ status: 'success', workout_key: 'day:2026-12-24' });
  }, 20_000);
});

describe('a long day-session send that a newer, corrected one overtook', () => {
  const session = (title: string) => ({ date: '2026-12-24', title, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 1000, targetType: 'no_target' }] }) as never;
  const MANY = ['r1', 'r2', 'r3', 'late'];
  const lateRows = () => mem.tables.workout_deliveries.filter((r) => r.athlete_id === 'late');
  beforeEach(() => mem.tables.athletes.push(...MANY.map((id) => ({ id, name: id, garmin_auth: { t: 1 }, status: 'active', approved: true, role: 'runner', group_id: null }))));

  it('leaves the correction on the watch, and does not count that runner as its own success', async () => {
    const { startDaySessionSend } = await import('@/lib/day-session/watch');
    const { notifyAthlete } = await import('@/lib/push');
    vi.mocked(notifyAthlete).mockClear();
    // Three runners at a time: the fourth is still in the old send's queue when the correction goes out.
    const open = hold();
    const old = await startDaySessionSend(session('old'), MANY, 'coach');
    await until(() => garmin.creates === 3);
    garmin.gate = null;
    await (await startDaySessionSend(session('corrected'), ['late'], null)).work;
    const corrected = lateRows().map((r) => r.garmin_workout_id);
    expect(corrected).toHaveLength(1);
    open();
    await old.work;
    expect(lateRows().map((r) => r.garmin_workout_id)).toEqual(corrected);
    expect(garmin.account.has(corrected[0])).toBe(true);
    expect(garmin.creates).toBe(4);
    const told = vi.mocked(notifyAthlete).mock.calls.map((c) => c[0] as unknown as { athleteId: string; copy: (l: string) => { title: string } }).filter((c) => c.athleteId === 'coach');
    expect(told).toHaveLength(1);
    expect(told[0].copy('en').title).toContain('3');
    expect(told[0].copy('en').title).not.toContain('4');
  }, 20_000);

  it('a queue that cannot be read is not a queue that is gone: the send goes out', async () => {
    const { startDaySessionSend } = await import('@/lib/day-session/watch');
    dayUnreadable = true;
    await (await startDaySessionSend(session('x'), ['late'], null)).work;
    expect(garmin.creates).toBe(1);
    expect(lateRows().map((r) => r.status)).toEqual(['success']);
  });

  it('who is overtaken: its place is gone, or a newer send has one; a delivery that ended late says nothing', async () => {
    const { isSuperseded } = await import('@/lib/day-session/watch');
    const q = (id: string, at: string) => ({ id, created_at: at, workout_data: { queued: true } });
    const mine = q('mine', '10:00');
    expect(isSuperseded([], 'mine')).toBe(true);
    expect(isSuperseded([mine], 'mine')).toBe(false);
    expect(isSuperseded([mine, q('newer', '10:01')], 'mine')).toBe(true);
    expect(isSuperseded([mine, q('older', '09:59')], 'mine')).toBe(false);
    expect(isSuperseded([mine, { id: 'done', created_at: '10:05', workout_data: { name: 'x' } }], 'mine')).toBe(false);
  });
});

it('the words: the planner tries again by itself, the tracking screen says why', () => {
  const error = 'send-running: another send for this runner and day has not finished';
  expect(classifyPushError(error)).toEqual({ state: 'backoff', code: 'send_running' });
  expect(reasonText(error)).toBe(SEND_RUNNING_MESSAGE);
});
