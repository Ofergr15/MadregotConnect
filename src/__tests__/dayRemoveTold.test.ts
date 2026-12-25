// Taking a one-day session off a watch: "removed" only when its delivery rows are gone. For an Apple Watch the rows are
// the workout, and after "removed" the session itself is deleted. Synthetic people, no Garmin.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, dateOf, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
const { removeFromOneWatch, startDaySessionSend, watchHolders, watchStatus } = await import('@/lib/day-session/watch');

const TIMEOUT = { code: '57014', message: 'timeout' };
const NO_COLUMN = { code: '42703', message: 'column workout_deliveries.provider does not exist' };

/** The next deletes of delivery rows answer these errors, in turn, and delete nothing. */
function deletesFail(...errors: object[]) {
  const from = w.client.from.bind(w.client);
  w.client.from = ((t: string) => {
    const q = from(t) as never as Record<string, unknown>;
    const del = (q.delete as () => unknown).bind(q);
    q.delete = () => {
      const r = del() as object;
      const error = errors.shift();
      return error ? Object.assign(r, { then: (ok: (x: unknown) => unknown) => Promise.resolve({ data: null, error }).then(ok) }) : r;
    };
    return q;
  }) as never;
}
const remove = () => removeFromOneWatch(dateOf(4), 'a');
const rows = () => w.tables.workout_deliveries.length;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); vi.spyOn(console, 'error').mockImplementation(() => {});
  w = watchWorld(); w.runner('a', { garmin_auth: null });
  w.delivery('a', null, 4, { provider: 'apple', garmin_workout_id: null });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('the rows of an Apple Watch not deleted: failed, and a second try finishes it', async () => {
  // Also when a delete by our own key would have gone through: that one leaves Apple's row.
  deletesFail(TIMEOUT);
  expect(await remove()).toMatchObject({ athleteId: 'a', status: 'failed', error: expect.stringMatching(/[א-ת]/) });
  expect(rows()).toBe(1);
  expect(await remove()).toEqual({ athleteId: 'a', status: 'removed' });
  expect(rows()).toBe(0);
});

it('before the Apple columns: our own row goes by its key, and is "removed" only if it did', async () => {
  w.tables.workout_deliveries.length = 0;
  w.delivery('a', null, 4, { workout_key: `day:${dateOf(4)}`, garmin_workout_id: null });
  deletesFail(NO_COLUMN, TIMEOUT);
  expect(await remove()).toMatchObject({ status: 'failed' });
  expect(rows()).toBe(1);
  deletesFail(NO_COLUMN);
  expect(await remove()).toEqual({ athleteId: 'a', status: 'removed' });
  expect(rows()).toBe(0);
});

describe('the read with the Apple columns fails, and the older one without them works', () => {
  /** Only reads that ask for `provider` answer the error. */
  const appleReadFails = (error: object) => {
    const from = w.client.from.bind(w.client);
    w.client.from = ((t: string) => {
      const q = from(t) as never as Record<string, unknown>;
      const select = (q.select as (...a: unknown[]) => unknown).bind(q);
      q.select = (c: string, ...rest: unknown[]) => {
        const r = select(c, ...rest) as object;
        return t === 'workout_deliveries' && /\bprovider\b/.test(c) ? Object.assign(r, { then: (ok: (x: unknown) => unknown) => Promise.resolve({ data: null, error }).then(ok) }) : r;
      };
      return q;
    }) as never;
  };
  const ours = () => { w.runner('b'); w.delivery('b', null, 4, { workout_key: `day:${dateOf(4)}` }); };

  it('for a passing reason: an error, never a list without the Apple Watches', async () => {
    ours();
    expect((await watchHolders(dateOf(4))).map((h) => h.athleteId).sort()).toEqual(['a', 'b']);
    appleReadFails(TIMEOUT);
    await expect(watchHolders(dateOf(4))).rejects.toThrow();
    await expect(watchStatus(dateOf(4))).rejects.toThrow();
    await expect(remove()).rejects.toThrow();
    expect(rows()).toBe(2);
  });

  it('because the columns are not there yet: our own rows, as before', async () => {
    ours();
    appleReadFails(NO_COLUMN);
    expect((await watchHolders(dateOf(4))).map((h) => h.athleteId)).toEqual(['b']);
  });

  it('a send still finds its own earlier copy, and leaves one on the watch', async () => {
    ours();
    appleReadFails(TIMEOUT);
    const s = await startDaySessionSend({ date: dateOf(4), title: 'חדש', steps: w.workout(4, 'x').steps } as never, ['b'], null);
    await s.work;
    expect(onAccount()).toEqual([`${dateOf(4)} חדש`]);
  });
});
