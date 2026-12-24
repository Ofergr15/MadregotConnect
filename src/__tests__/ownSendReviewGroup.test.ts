// The App Review group is a row in `groups` and is not one of the club's packs. With a goal on it,
// a runner's own send and "one day again" put another pack's week on the watch.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { FakeGarminClient, NOW, WEEK, dateOf, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/athletes/test-accounts', async (orig) => ({ ...(await orig<object>()), testOnlyGroupIds: async () => new Set(['review']) }));

const session = (date: string) => ({ id: 's', date, title: 'one day', publishedAt: '2026-12-20T00:00:00Z', steps: w.workout(5, '').steps });
vi.mock('@/lib/day-session/server', async (orig) => ({ ...(await orig<object>()), readDaySession: async (date: string) => ({ setup: true, session: session(date) }) }));

const { sendWaitingAfterReconnect } = await import('@/lib/watch/reconnect');
const { pushOwnWeek } = await import('@/lib/watch/own-week');
const { resendOwnDay } = await import('@/lib/watch/resend-day');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  w = watchWorld();
  w.tables.groups.unshift({ id: 'review', coach_id: COACH_ID, name: 'review', pace_profile: { marathonGoal: 'SUB 2:00' }, created_at: '2026-02-01' });
  const copy = (name: string) => ({ workouts: [w.workout(4, name)] });
  w.plan(null, [], '', { parsed_workouts: { group1: copy('pack 1'), group2: copy('pack 2'), group3: copy('pack 3') } });
});
afterEach(() => vi.useRealTimers());

it.each([['g1', 'pack 1'], ['g2', 'pack 2'], ['g3', 'pack 3']])('a runner of %s gets the week of %s, by both sends', async (group_id, name) => {
  w.runner('a', { group_id });
  expect(await pushOwnWeek('a', WEEK)).toMatchObject({ status: 'ok' });
  expect(onAccount()).toEqual([expect.stringContaining(name)]);
  expect(await resendOwnDay('a', dateOf(4))).toMatchObject({ status: 'ok' });
  expect(onAccount()).toEqual([expect.stringContaining(name)]);
});

// The club's week stops there (watchPlanReadFails.test.ts); a week written for them asks no pack.
it('the packs could not be read: a trainee still gets their own academy week', async () => {
  w.runner('a', { is_academy: true });
  w.plan('a', [4], 'mine');
  const from = w.client.from.bind(w.client);
  w.client.from = ((t: string) => from(t === 'groups' ? 'not_readable' : t)) as never;
  expect(await pushOwnWeek('a', WEEK)).toMatchObject({ status: 'ok' });
  expect(await resendOwnDay('a', dateOf(4))).toMatchObject({ status: 'ok' });
  expect(onAccount()).toEqual([expect.stringContaining('mine')]);
});

it('a reconnect: a one-day session that stopped does not take the week with it, nor what already went', async () => {
  w.runner('a'); w.runner('b');
  w.delivery('b', String(w.tables.weekly_plans[0].id), 4);
  w.daySession(5);
  w.delivery('a', null, 5, { workout_key: `day:${dateOf(5)}`, status: 'failed', garmin_workout_id: null });
  const from = w.client.from.bind(w.client);
  let reads = 0;
  w.client.from = ((t: string) => from(t === 'groups' && ++reads === 1 ? 'not_readable' : t)) as never;
  expect(await sendWaitingAfterReconnect('a')).toBe(1);
  expect(onAccount().filter((x) => x.includes('pack 1'))).toHaveLength(1);
});
