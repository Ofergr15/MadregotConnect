// A reconnect sends the waiting one-day sessions and then the week. A session that did not go used to
// have the club's workout of its date put on the watch instead, and then nothing said it was missing.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, onAccount, watchWorld } from './helpers/watch-world';
import { failingReads, filtersBy, type ReadCall } from './helpers/failing-reads';

let w: ReturnType<typeof watchWorld>;
let fails: (table: string, calls: ReadCall[]) => boolean = () => false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => failingReads(w.client, (t, c) => fails(t, c)) }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
const readDaySession = vi.fn();
vi.mock('@/lib/day-session/server', async (orig) => ({ ...(await orig<object>()), readDaySession: (d: string) => readDaySession(d) }));

const { sendWaitingAfterReconnect } = await import('@/lib/watch/reconnect');
const { pushOwnWeek } = await import('@/lib/watch/own-week');
const { missingForAthletes } = await import('@/lib/watch/missing');

const missing = async () => (await missingForAthletes([w.tables.athletes[0] as never], WEEK, dateOf(3), w.client as never)).get('a')!.missing;
const mine = () => onAccount().filter((x) => !x.includes('קודם'));

beforeEach(() => {
  fails = () => false;
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  w = watchWorld();
  readDaySession.mockReset().mockImplementation(async (date: string) => ({ setup: true, session: { id: 's', date, title: 'one day', publishedAt: '2026-12-20T00:00:00Z', steps: w.workout(5, '').steps } }));
  const club = w.plan(null, [4, 5], 'club');
  w.runner('a'); w.runner('b');
  w.delivery('b', club, 4);
  w.daySession(5);
  w.delivery('a', null, 5, { workout_key: `day:${dateOf(5)}`, status: 'failed', garmin_workout_id: null });
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

it.each([
  ['Garmin refused it', () => { vi.spyOn(FakeGarminClient.prototype, 'createWorkout').mockRejectedValueOnce(new Error('no')); }],
  ['it could not be read', () => { readDaySession.mockRejectedValueOnce(new Error('down')); }],
])("a one-day session that did not go (%s): the club's workout of that date does not take its place", async (_why, breakIt) => {
  breakIt();
  expect(await sendWaitingAfterReconnect('a')).toBe(1);
  expect(mine()).toEqual([`${dateOf(4)} club`]);
  expect(await missing()).toEqual([dateOf(5)]);
});

it("the packs train on different days and could not be read: \"not read\", not \"nothing was waiting\", and nothing goes", async () => {
  w.tables.weekly_plans[0].parsed_workouts = { group1: { workouts: [w.workout(4, 'club')] }, group2: { workouts: [w.workout(4, 'club')] }, group3: { workouts: [w.workout(6, 'club')] } };
  fails = (table) => table === 'groups';
  expect(await sendWaitingAfterReconnect('a')).toBeNull();
  expect(mine()).toEqual([]);
});

it("the club's workout on the watch does not stand for a session that failed; the session itself does", async () => {
  expect(await pushOwnWeek('a', WEEK)).toMatchObject({ status: 'ok' });
  expect(await missing()).toEqual([dateOf(5)]);
  expect(await sendWaitingAfterReconnect('a')).toBe(1);
  expect(mine().some((x) => x.includes('one day'))).toBe(true);
  expect(await missing()).toEqual([]);
});

describe('a one-day session that is no longer published left its delivery row behind', () => {
  const gone = [
    ['taken back', () => { w.tables.day_sessions[0].published_at = null; readDaySession.mockResolvedValue({ setup: true, session: { id: 's', date: dateOf(5), title: 'one day', publishedAt: null, steps: w.workout(5, '').steps } }); }],
    ['deleted', () => { w.tables.day_sessions.length = 0; readDaySession.mockResolvedValue({ setup: true, session: null }); }],
  ] as const;

  it.each(gone)("%s: the club's workout goes out for the date, and the date is not missing any more", async (_how, takeAway) => {
    takeAway();
    expect(await missing()).toEqual([dateOf(4), dateOf(5)]);
    expect(await sendWaitingAfterReconnect('a')).toBe(2);
    expect(mine()).toEqual([`${dateOf(4)} club`, `${dateOf(5)} club`]);
    expect(await missing()).toEqual([]);
  });

  it.each(gone)("%s, and it is the only day waiting: a reconnect still sends the club's workout", async (_how, takeAway) => {
    takeAway();
    w.delivery('a', w.tables.weekly_plans[0].id, 4);
    expect(await sendWaitingAfterReconnect('a')).toBe(1);
    expect(await missing()).toEqual([]);
  });

  it.each(gone)('%s, on a day the club does not train: nothing is expected', async (_how, takeAway) => {
    takeAway();
    w.tables.weekly_plans[0].parsed_workouts = { workouts: [w.workout(4, 'club')] };
    expect(await missing()).toEqual([dateOf(4)]);
  });
});

it('the sessions could not be read: the rows count as they did, and a caller that asks to know is told', async () => {
  const from = w.client.from.bind(w.client);
  w.client.from = ((t: string) => from(t === 'day_sessions' ? 'not_readable' : t)) as never;
  await pushOwnWeek('a', WEEK);
  expect(await missing()).toEqual([dateOf(5)]);
  await expect(missingForAthletes([w.tables.athletes[0] as never], WEEK, dateOf(3), w.client as never, { orThrow: true })).rejects.toThrow('one-day sessions');
});

describe('R119-11: what waits for them was not read', () => {
  it.each<[string, (table: string, calls: ReadCall[]) => boolean]>([
    ['the runner', (t, c) => t === 'athletes' && filtersBy(c, 'eq', 'id')],
    ['whether they are approved', (t, c) => t === 'athletes' && filtersBy(c, 'in', 'id')],
    ['the one-day sessions', (t, c) => t === 'workout_deliveries' && filtersBy(c, 'like', 'workout_key')],
  ])('%s: nothing is sent, and it is "not known", not 0', async (_what, pick) => {
    fails = pick;
    expect(await sendWaitingAfterReconnect('a')).toBeNull();
    expect(mine()).toEqual([]);
  });

  it('no watch: 0', async () => {
    w.tables.athletes[0].garmin_auth = null;
    expect(await sendWaitingAfterReconnect('a')).toBe(0);
  });
});
