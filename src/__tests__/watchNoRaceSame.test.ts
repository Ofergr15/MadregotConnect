// With no race written for the runner, every send ends as it did before the race rule (lib/garmin/push-week.ts).
// This file passes on the commit before that rule too: that is what it is for.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
const notify = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: notify, notifyAthletes: vi.fn() }));
vi.mock('@/lib/plans/cache', async (orig) => ({ ...(await orig<object>()), revalidateWeeklyPlans: () => {} }));

const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');
const { unpublish } = await import('@/lib/plan-builder/server');

const send = (planId: string, days: number[], name: string) => pushWeekToAthlete({
  supabase: w.client as never, athlete: { id: 'a', name: 'a', garmin_auth: { t: 1 } }, plannedWorkouts: days.map((d) => w.workout(d, name)) as never,
  weekStartDate: WEEK, planId, paceTarget: false, cleanDayOnce: true,
});
const rows = () => w.tables.workout_deliveries.map((r) => `${r.workout_date} ${r.plan_id === own ? 'own' : 'club'} ${r.status}`).sort();
let club = '', own = '';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); notify.mockReset(); own = '';
  club = w.plan(null, [4, 5], 'מועדון');
});
afterEach(() => vi.useRealTimers());

it("a club send, and the same again: the club's week once, and the runner is told each time", async () => {
  w.runner('a');
  for (const told of [1, 2]) {
    const r = await send(club, [4, 5], 'מועדון');
    expect(r).toMatchObject({ status: 'success' });
    expect(r).not.toHaveProperty('nothingSent');
    expect(onAccount()).toEqual([`${dateOf(4)} מועדון`, `${dateOf(5)} מועדון`]);
    expect(rows()).toEqual([`${dateOf(4)} club success`, `${dateOf(5)} club success`]);
    expect(notify).toHaveBeenCalledTimes(told);
  }
});

describe('a trainee who is also in a club pack', () => {
  beforeEach(() => { w.runner('a', { is_academy: true }); own = w.plan('a', [4], 'אישי'); });

  it("the coach's send, and the same again: their workout takes the club's place on its day", async () => {
    await send(club, [4, 5], 'מועדון');
    for (let i = 0; i < 2; i++) {
      const r = await send(own, [4], 'אישי');
      expect(r).toMatchObject({ status: 'success' });
      expect(r).not.toHaveProperty('nothingSent');
      expect(onAccount()).toEqual([`${dateOf(4)} אישי`, `${dateOf(5)} מועדון`]);
      expect(rows()).toEqual([`${dateOf(4)} own success`, `${dateOf(5)} club success`]);
    }
    expect(notify).toHaveBeenCalledTimes(3);
  });

  it('a club send of only the day their coach has: nothing moves, nobody is told, and the answer is as before', async () => {
    await send(own, [4], 'אישי');
    notify.mockClear();
    const r = await send(club, [4], 'מועדון');
    expect(r).toMatchObject({ status: 'success', workoutIds: [] });
    expect(r).not.toHaveProperty('nothingSent');
    expect(notify).not.toHaveBeenCalled();
    expect(onAccount()).toEqual([`${dateOf(4)} אישי`]);
  });

  it('their week was taken back: the workout stays, the club send leaves its day alone, and the coach can send again', async () => {
    w.tables.weekly_plan_versions.push({ id: 'v', plan_id: own, state: 'published', week_start: WEEK, athlete_id: 'a', version: 1, body: { workouts: [] }, published_at: '2026-12-19T00:00:00Z', source: null });
    await send(own, [4], 'אישי');
    expect(await unpublish(w.client as never, WEEK, 'a')).toBe(true);
    expect(onAccount()).toEqual([`${dateOf(4)} אישי`]);
    await send(club, [4, 5], 'מועדון');
    expect(onAccount()).toEqual([`${dateOf(4)} אישי`, `${dateOf(5)} מועדון`]);
    expect(await send(own, [4], 'אישי')).toMatchObject({ status: 'success' });
    expect(onAccount()).toEqual([`${dateOf(4)} אישי`, `${dateOf(5)} מועדון`]);
  });

  it('a week written by hand before races were marked: the coach\'s send takes its day, as before', async () => {
    const hand = w.plan('a', [4], 'ביד', { status: 'draft' }, { manual: true });
    await send(hand, [4], 'ביד');
    expect(onAccount()).toEqual([`${dateOf(4)} ביד`]);
    const r = await send(own, [4], 'אישי');
    expect(r).not.toHaveProperty('nothingSent');
    expect(onAccount()).toEqual([`${dateOf(4)} אישי`]);
    expect(garmin.creates).toBe(2);
  });
});
