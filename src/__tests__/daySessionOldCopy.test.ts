// A one-day session sent again: a delete that failed is not a workout that is gone. Garmin is asked, and
// the record of a copy that is (or may be) still there stays, so that a later send or removal finds it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
/** What Garmin answers to a delete and to "is it there"; null = it works. */
const g = { del: null as string | null, exists: null as string | null, asked: 0 };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class extends FakeGarminClient {
    async deleteWorkout(id: string) { if (g.del) throw new Error(g.del); return super.deleteWorkout(id); }
    async workoutExists(id: string) { g.asked++; if (g.exists) throw new Error(g.exists); return super.workoutExists(id); }
  },
}));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => false }));
const { startDaySessionSend, removeFromOneWatch, watchStatus } = await import('@/lib/day-session/watch');
const { runnerState } = await import('@/lib/day-session/watch-status');

const DATE = dateOf(4);
const DOWN = 'ERROR: (503), Service Unavailable, {}';
let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  w = watchWorld(); w.runner('a');
  Object.assign(g, { del: null, exists: null, asked: 0 });
  log = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const send = async (name: string) => {
  vi.setSystemTime(Date.now() + 60_000); // each send is a minute after the one before
  await (await startDaySessionSend({ date: DATE, title: name, steps: w.workout(4, name).steps } as never, ['a'], null)).work;
};
const rows = () => w.tables.workout_deliveries;
const ids = () => rows().map((r) => r.garmin_workout_id).filter(Boolean);
const state = () => runnerState(rows() as never, Date.now())?.state;

it('a delete that works: the old one and its record go, and Garmin is not asked', async () => {
  await send('ראשון'); await send('שני');
  expect(onAccount()).toHaveLength(1);
  expect(rows()).toHaveLength(1);
  expect(g.asked).toBe(0);
});

it('gone already (the runner deleted it): the record goes', async () => {
  await send('ראשון');
  garmin.account.clear(); g.del = 'ERROR: (404), Not Found, {}';
  await send('שני');
  expect(rows()).toHaveLength(1);
  expect(rows()[0]).toMatchObject({ status: 'success' });
  expect(log).not.toHaveBeenCalled();
});

describe('Garmin fails', () => {
  it('all of it: the record stays, and the next send leaves one workout', async () => {
    await send('ראשון');
    const old = ids()[0];
    g.del = g.exists = garmin.fail = DOWN;
    await send('שני');
    expect(ids()).toEqual([old]);
    expect(state()).toBe('failed');
    // A second try while it is still down changes nothing, and keeps the record once.
    await send('שני');
    expect(ids()).toEqual([old]);
    g.del = g.exists = garmin.fail = null;
    await send('שני');
    expect(onAccount()).toHaveLength(1);
    expect(garmin.account.has(old as string)).toBe(false);
    expect(rows()).toHaveLength(1);
    expect(state()).toBe('ok');
  });

  it('only the delete: the new one goes out, both are on record, and taking the session off removes both', async () => {
    await send('ראשון');
    g.del = DOWN;
    await send('שני');
    expect(onAccount()).toHaveLength(2);
    expect(ids()).toHaveLength(2);
    expect(state()).toBe('ok');
    // Only the new one reads as being on the watch (my-watch, the reminder and a reconnect go by 'success').
    expect(rows().filter((r) => r.status === 'success')).toHaveLength(1);
    g.del = null;
    expect(await removeFromOneWatch(DATE, 'a')).toMatchObject({ status: 'removed' });
    expect(onAccount()).toEqual([]);
    expect(rows()).toEqual([]);
  });

  it('nothing that is still there is taken off beyond what the send asked for', async () => {
    await send('ראשון');
    const plan = w.plan('a', [2], 'אישי');
    w.delivery('a', plan, 2);
    g.del = g.exists = garmin.fail = DOWN;
    await send('שני');
    expect(onAccount()).toHaveLength(2);
    expect(rows().filter((r) => r.plan_id === plan)).toEqual([expect.objectContaining({ status: 'success' })]);
  });

  it('with several old copies it is asked once, not one timeout after another', async () => {
    for (const id of ['x1', 'x2', 'x3']) w.delivery('a', null, 4, { workout_key: `day:${DATE}`, garmin_workout_id: id });
    g.del = g.exists = garmin.fail = 'timeout of 30000ms exceeded';
    await send('שני');
    expect(g.asked).toBe(1);
    expect(ids().sort()).toEqual(['x1', 'x2', 'x3']);
  });

  it('the log names nobody', async () => {
    await send('ראשון');
    g.del = g.exists = DOWN;
    await send('שני');
    expect(log.mock.calls.flat().join(' ')).toContain('its record is kept: 1');
  });
});

describe('the tracking answer says whose old copy may still be there (oldCopies)', () => {
  it('beside "ok", when the new one arrived and the old one could not be removed; empty once it is', async () => {
    await send('ראשון');
    expect((await watchStatus(DATE)).oldCopies).toEqual([]);
    g.del = DOWN;
    await send('שני');
    const a = await watchStatus(DATE);
    expect(a.oldCopies).toEqual([{ athleteId: 'a', name: 'a' }]);
    expect(a.runners).toEqual([expect.objectContaining({ athleteId: 'a', state: 'ok' })]);
    expect(a.counts).toMatchObject({ ok: 1, failed: 0, total: 1 });
    expect(a.sentAt).toBe(rows().find((r) => r.status === 'success')!.created_at);
    g.del = null;
    await send('שלישי');
    expect((await watchStatus(DATE)).oldCopies).toEqual([]);
  });

  it('beside "failed", once per runner however many copies', async () => {
    for (const id of ['x1', 'x2']) w.delivery('a', null, 4, { workout_key: `day:${DATE}`, garmin_workout_id: id });
    g.del = g.exists = garmin.fail = DOWN;
    await send('שני');
    const a = await watchStatus(DATE);
    expect(a.oldCopies).toEqual([{ athleteId: 'a', name: 'a' }]);
    expect(a.runners).toEqual([expect.objectContaining({ athleteId: 'a', state: 'failed' })]);
  });
});
