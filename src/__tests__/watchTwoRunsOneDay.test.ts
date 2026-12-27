// Card 114: a morning run and an evening run on one day, on the watch. The real planner, sender and converter on a fake
// Garmin account; synthetic people only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
const h = vi.hoisted(() => ({ on: [] as string[] }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => ({})), notifyAthletes: vi.fn(async () => []) }));
vi.mock('@/lib/notifications/routing', () => ({ recipientsForKind: async () => [] }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async (f: string) => h.on.includes(f) }));

const { retryPush, runScheduledPlanPublishes } = await import('@/lib/plan-builder/server');
const { notifyAthlete } = await import('@/lib/push');
const db = () => w.client as never;
const THU = dateOf(4);
const MORNING = `${THU} בוקר: 8 קל`, EVENING = `${THU} ערב: סף`;
const week = (evening = 'ערב: סף') => ({ workouts: [w.workout(4, 'בוקר: 8 קל'), w.workout(4, evening)].map(({ workoutKey: _, ...x }) => x) });
const at = (sec: number) => new Date(NOW.getTime() + sec * 1000).toISOString();
const line = () => w.tables.plan_push_status.find((r) => r.athlete_id === 'a')!;
const version = (o: object = {}) => w.tables.weekly_plan_versions.push({ id: 'v', plan_id: w.plan(null, [], '', {}, week()), state: 'published', week_start: WEEK, athlete_id: null, version: 1, body: week(), source: null, publish_opts: null, publish_at: null, created_at: at(-7200), published_at: at(-7200), ...o });
const rows = (status = 'success') => w.tables.workout_deliveries.filter((d) => d.status === status);

describe.each([['the earlier one off first', []], ['the new one first', ['watch_new_before_old']]])('two runs on one day, %s', (_, on) => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); h.on = [...on]; vi.mocked(notifyAthlete).mockClear();
    w.runner('a');
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('both are there, each by its own name, and each has its own line', async () => {
    version();
    await retryPush(db(), 'v', ['a']);
    expect(onAccount()).toEqual([MORNING, EVENING]);
    expect(rows().map((d) => d.workout_key).sort()).toEqual(['day-4-part-1-morning', 'day-4-part-2-evening']);
    expect(line()).toMatchObject({ state: 'sent' });
  });

  it('sent again: still two, never three', async () => {
    version();
    await retryPush(db(), 'v', ['a']);
    await retryPush(db(), 'v', ['a']);
    expect(onAccount()).toEqual([MORNING, EVENING]);
    expect(rows()).toHaveLength(2);
  });

  it('the morning was run and the evening changed: the morning stays as it is, and only the evening is replaced', async () => {
    version();
    await retryPush(db(), 'v', ['a']);
    vi.setSystemTime(new Date(`${THU}T12:00:00Z`));
    const morning = rows().find((d) => d.workout_key === 'day-4-part-1-morning')!;
    w.tables.athlete_activities.push({ id: 'run', athlete_id: 'a', garmin_workout_id: morning.garmin_workout_id, start_time: `${THU}T06:00:00Z` });
    w.tables.weekly_plan_versions[0].body = week('ערב: קל');
    await retryPush(db(), 'v', ['a']);
    expect(onAccount()).toEqual([MORNING, `${THU} ערב: קל`]);
    expect(garmin.account.has(String(morning.garmin_workout_id))).toBe(true);
  });

  it('Garmin refuses the evening: it is not called sent, and one more press leaves exactly two', async () => {
    version();
    const create = FakeGarminClient.prototype.createWorkout;
    vi.spyOn(FakeGarminClient.prototype, 'createWorkout').mockImplementation(async function (this: FakeGarminClient, x: { workoutName: string }) {
      if (x.workoutName.startsWith('ערב')) throw new Error('refused');
      return create.call(this, x);
    });
    await retryPush(db(), 'v', ['a']);
    expect(line().state).toBe('failed');
    expect(onAccount()).not.toContain(EVENING);
    // The clock does not send it by itself: only a person's press does.
    await runScheduledPlanPublishes(db(), new Date(at(3600)));
    expect(onAccount()).not.toContain(EVENING);
    vi.mocked(FakeGarminClient.prototype.createWorkout).mockRestore();
    await retryPush(db(), 'v', ['a']);
    expect(onAccount()).toEqual([MORNING, EVENING]);
    expect(line().state).toBe('sent');
  });

  it('a week at its set time: both, once, and the next run of the clock adds nothing', async () => {
    version({ state: 'scheduled', plan_id: null, published_at: null, publish_at: at(-1), publish_opts: { notify: false, push: true } });
    w.tables.weekly_plans.length = 0;
    await runScheduledPlanPublishes(db(), NOW);
    await runScheduledPlanPublishes(db(), new Date(at(60)));
    expect(onAccount()).toEqual([MORNING, EVENING]);
    expect(garmin.creates).toBe(2);
  });

  it('the line "sent" that the database refused once is written again: the clock does not send the day twice', async () => {
    version();
    const from = w.client.from;
    let refused = 0;
    w.client.from = (t: string) => {
      const q = from(t);
      if (t !== 'plan_push_status') return q;
      const upsert = q.upsert.bind(q);
      q.upsert = (row: { state?: string }, o: unknown) => (row.state === 'sent' && !refused++ ? Promise.resolve({ data: null, error: { message: 'timeout' } }) : upsert(row, o));
      return q;
    };
    await retryPush(db(), 'v', ['a']);
    expect(refused).toBeGreaterThan(0);
    expect(line().state).toBe('sent');
    vi.setSystemTime(new Date(at(1200)));
    await runScheduledPlanPublishes(db(), new Date(at(1200)));
    expect(garmin.creates).toBe(2);
    expect(notifyAthlete).toHaveBeenCalledTimes(1);
  });
});
