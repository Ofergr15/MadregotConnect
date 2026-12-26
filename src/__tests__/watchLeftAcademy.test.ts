// Someone who left the academy and is still in a club pack gets the club's workout on every day,
// also on days their old coach's workout was sent for. Nothing is taken off the watch here: that is one named
// account's (watch_club_after_academy, watchClubAfterAcademy.test.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
const h = vi.hoisted(() => ({ youth: [] as string[] }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), youthAthleteIds: async () => ({ ids: new Set(h.youth), failed: false }) }));

const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');

let club: string;
const clubSend = () => pushWeekToAthlete({
  supabase: w.client as never, athlete: { id: 'a', name: 'a', garmin_auth: { t: 1 } }, plannedWorkouts: [w.workout(4, 'מועדון'), w.workout(5, 'מועדון')] as never,
  weekStartDate: WEEK, planId: club, paceTarget: false, cleanDayOnce: true,
});
const BOTH = [`${dateOf(4)} מועדון`, `${dateOf(4)} קודם`, `${dateOf(5)} מועדון`];
const CLUB_SKIPS_THURSDAY = [`${dateOf(4)} קודם`, `${dateOf(5)} מועדון`];
/** A runner whose own week put a workout on Thursday. */
const withOwn = (athlete: object, blob: object = {}) => {
  w.runner('a', athlete as never);
  w.delivery('a', w.plan('a', [4], 'אישי', {}, blob as never), 4);
  club = w.plan(null, [4, 5], 'מועדון');
};

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); h.youth = []; });
afterEach(() => vi.useRealTimers());

describe("the club's send on a day an own week was sent for", () => {
  it('left the academy: the club workout goes, beside the old one', async () => {
    withOwn({ is_academy: false });
    await clubSend();
    expect(onAccount()).toEqual(BOTH);
  });

  it.each([
    ['still in the academy', { is_academy: true }, {}, []],
    ['a week written by hand, academy or not', { is_academy: false }, { manual: true }, []],
    ['a youth', { is_academy: false }, {}, ['a']],
  ])('%s: the day stays theirs', async (_n, athlete, blob, youth) => {
    withOwn(athlete, blob); h.youth = youth;
    await clubSend();
    expect(onAccount()).toEqual(CLUB_SKIPS_THURSDAY);
  });

  it('whether they are in the academy could not be read: the day is skipped, never two workouts by mistake', async () => {
    withOwn({ is_academy: false });
    const from = w.client.from.bind(w.client);
    w.client.from = ((t: string) => {
      const q = from(t);
      if (t !== 'athletes') return q;
      const select = q.select.bind(q);
      q.select = ((c: string) => { if (c === 'is_academy') throw new Error('down'); return select(c); }) as never;
      return q;
    }) as never;
    await clubSend();
    expect(onAccount()).toEqual(CLUB_SKIPS_THURSDAY);
  });
});

/** Every read of `columns` from `table` fails from here on. */
const readFails = (table: string, columns: string) => {
  const from = w.client.from.bind(w.client);
  w.client.from = ((t: string) => {
    const q = from(t);
    if (t !== table) return q;
    const select = q.select.bind(q);
    q.select = ((c: string) => {
      if (c !== columns) return select(c);
      const down: unknown = new Proxy({}, { get: (_o, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }).then(ok) : () => down) });
      return down;
    }) as never;
    return q;
  }) as never;
};

it("what their own week put on the watch was not read: the club's send fails, and nothing on the watch changes", async () => {
  withOwn({ is_academy: true });
  const before = onAccount();
  readFails('workout_deliveries', 'plan_id, workout_date, status');
  expect(await clubSend()).toMatchObject({ status: 'failed' });
  expect(onAccount()).toEqual(before);
});
