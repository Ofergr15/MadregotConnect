// A read that fails is "not read", never "they have no week of their own": nothing goes to the
// watch in its place, and nothing is called missing.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));

const { pushOwnWeek } = await import('@/lib/watch/own-week');
const { resendOwnDay } = await import('@/lib/watch/resend-day');
const { missingForAthletes } = await import('@/lib/watch/missing');
const { sendWaitingAfterReconnect } = await import('@/lib/watch/reconnect');

/** Reads of `table` narrowed by `col` with one of `by` answer an error. */
function fails(table: string, col: string, by = ['eq', 'in', 'is']) {
  const from = w.client.from.bind(w.client);
  const answer = { data: null, error: { message: 'timeout' } };
  w.client.from = ((t: string) => {
    const q = from(t) as never as Record<string, (...a: unknown[]) => unknown>;
    if (t === table) for (const k of by) {
      const real = q[k].bind(q);
      q[k] = (c, v) => {
        const r = real(c, v);
        if (c === col) Object.assign(q, { then: (ok: (x: unknown) => unknown) => Promise.resolve(answer).then(ok), maybeSingle: async () => answer });
        return r;
      };
    }
    return q;
  }) as never;
}
const missing = async () => (await missingForAthletes([w.tables.athletes[0] as never], WEEK, dateOf(3), w.client as never)).get('a')!;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld();
  w.runner('a', { is_academy: true }); w.runner('b');
  w.plan('a', [4], 'אישי');
  w.delivery('b', w.plan(null, [4, 5], 'מועדון'), 5);
  garmin.account.clear();
});
afterEach(() => vi.useRealTimers());

describe("the runner's own weeks could not be read", () => {
  const ownFails = () => fails('weekly_plans', 'athlete_id', ['eq', 'in']); // the club's week is read with `.is`
  it('their send, one day again, and a reconnect send nothing', async () => {
    ownFails();
    expect(await pushOwnWeek('a')).toEqual({ status: 'failed', error: 'plan-not-read' });
    expect(await resendOwnDay('a', dateOf(4))).toEqual({ status: 'failed', error: 'plan-not-read' });
    expect(await sendWaitingAfterReconnect('a')).toBe(0);
    expect(onAccount()).toEqual([]);
  });
  it('nothing is missing', async () => { ownFails(); expect((await missing()).missing).toEqual([]); });
});

describe("the club's week could not be read", () => {
  beforeEach(() => { w.tables.athletes[0].is_academy = false; });
  it('a club runner is told it failed, not that there is no week', async () => {
    fails('weekly_plans', 'athlete_id', ['is']);
    expect(await pushOwnWeek('a')).toEqual({ status: 'failed', error: 'plan-not-read' });
    expect(await resendOwnDay('a', dateOf(4))).toEqual({ status: 'failed', error: 'plan-not-read' });
  });
});

it('the runner could not be read: failed, not "Garmin is not connected"', async () => {
  fails('athletes', 'id');
  expect(await pushOwnWeek('a')).toEqual({ status: 'failed', error: 'plan-not-read' });
  expect(await resendOwnDay('a', dateOf(4))).toEqual({ status: 'failed', error: 'plan-not-read' });
});

it("the packs could not be read: the club's week does not go at another pack's paces", async () => {
  w.tables.athletes[0].is_academy = false;
  fails('groups', 'coach_id');
  expect(await pushOwnWeek('a')).toEqual({ status: 'failed', error: 'plan-not-read' });
  expect(await resendOwnDay('a', dateOf(4))).toEqual({ status: 'failed', error: 'plan-not-read' });
  expect(onAccount()).toEqual([]);
});

it('what was delivered could not be read: nothing is missing, and a reconnect sends nothing', async () => {
  w.tables.athletes[0].is_academy = false;
  expect((await missing()).missing).toEqual([dateOf(4), dateOf(5)]);
  fails('workout_deliveries', 'athlete_id');
  expect((await missing()).missing).toEqual([]);
  expect(await sendWaitingAfterReconnect('a')).toBe(0);
  expect(onAccount()).toEqual([]);
});
