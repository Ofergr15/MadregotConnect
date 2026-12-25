// The club's week published again from the plan builder, over what was sent: only from today on. A day that has
// passed is not deleted from a watch and sent again. Synthetic data only; the clock is Wednesday.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => true }));
const { pushToAthletes } = await import('@/lib/plan-builder/server');

const send = async (days: number[], who: string | null = null) => {
  const workouts = days.map((d) => w.workout(d, 'חדש'));
  const plan_id = w.plan(who, [], '', { parsed_workouts: { workouts } });
  for (const d of [0, 4]) w.delivery('a', plan_id, d);
  await pushToAthletes(w.client as never, { id: 'v', plan_id, week_start: WEEK, athlete_id: who, state: 'published', body: { workouts } } as never, [w.tables.athletes.find((a) => a.id === 'a')]);
};
const line = () => w.tables.plan_push_status[0];

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); w.runner('a'); });
afterEach(() => { vi.useRealTimers(); });

describe("the club's week", () => {
  it('a day that has passed stays on the watch as it was; the days from today on are replaced', async () => {
    await send([0, 3, 4]);
    expect(onAccount()).toEqual([`${dateOf(0)} קודם`, `${dateOf(3)} חדש`, `${dateOf(4)} חדש`]);
    expect(garmin.creates).toBe(2);
    expect(line()).toMatchObject({ state: 'sent' });
    expect(w.tables.workout_deliveries.filter((r) => r.workout_date === dateOf(0))).toMatchObject([{ status: 'success' }]);
  });

  it('every day has passed: "nothing to send", and the watch is not touched', async () => {
    await send([0, 1]);
    expect(onAccount()).toEqual([`${dateOf(0)} קודם`, `${dateOf(4)} קודם`]);
    expect(garmin.creates).toBe(0);
    expect(line()).toMatchObject({ state: 'skipped', error_code: 'nothing_to_send', retry_at: null });
  });
});

it("a trainee's own week goes whole, as before", async () => {
  Object.assign(w.tables.athletes[0], { is_academy: true });
  await send([0, 4], 'a');
  expect(onAccount()).toEqual([`${dateOf(0)} חדש`, `${dateOf(4)} חדש`]);
  expect(line()).toMatchObject({ state: 'sent' });
});
