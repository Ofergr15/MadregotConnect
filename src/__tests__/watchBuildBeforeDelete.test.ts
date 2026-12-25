// A workout that cannot be built for Garmin fails the send before anything is taken off the watch.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); });
afterEach(() => vi.useRealTimers());

it.each([['club', null], ['personal', 'a']])("a %s week with one workout that cannot be built: every day stays as it was", async (_n, who) => {
  w.runner('a', { is_academy: !!who });
  const other = w.plan(null, [4], 'x'), id = w.plan(who, [4, 5], 'חדש');
  for (const d of [4, 5]) w.delivery('a', id, d);
  w.delivery('a', other, 4); w.delivery('a', id, 6);
  const before = onAccount();
  const r = await pushWeekToAthlete({
    supabase: w.client as never, athlete: { id: 'a', name: 'a', garmin_auth: { t: 1 } }, weekStartDate: WEEK, planId: id, paceTarget: false, cleanDayOnce: true,
    plannedWorkouts: [w.workout(4, 'חדש'), { ...w.workout(5, 'שבור'), steps: [null] }] as never, removedKeys: ['day-6-part-1-single'],
  });
  expect(r.status).toBe('failed');
  expect(onAccount()).toEqual(before);
  expect(w.tables.workout_deliveries.filter((x) => x.status === 'success')).toHaveLength(4);
});
