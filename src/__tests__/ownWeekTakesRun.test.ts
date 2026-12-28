import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const h = vi.hoisted(() => ({ on: true }));
vi.mock('@/lib/features/club-switch', () => ({ clubSwitchOn: async (f: string) => f === 'own_week_takes_run' && h.on }));
import { matchAthleteActivities, resetProviderPlanProbe } from '@/lib/plans/match-athlete-activities';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';

/**
 * `own_week_takes_run`: a run was tied by itself to the club's workout, and then the trainee's own week of the same dates
 * was published. The run is the own week's from then on. Never a tie a person made, and never a moment with no tie.
 */
const ATHLETE = 'a-1', CLUB = 'p-club', OWN = 'p-own', W = '2026-12-27';
const SCHEMA = {
  athletes: ['id', 'group_id'],
  groups: ['id', 'name'],
  weekly_plans: ['id', 'week_start_date', 'athlete_id', 'parsed_workouts', 'created_at', 'status'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'activity_name', 'garmin_workout_id', 'provider_plan_id', 'created_at'],
  workout_deliveries: ['id', 'workout_date', 'plan_id', 'athlete_id', 'garmin_workout_id', 'workout_key', 'device_confirmed_at', 'provider', 'provider_plan_id', 'created_at'],
  activity_plan_matches: ['id', 'activity_id', 'athlete_id', 'weekly_plan_id', 'workout_key', 'group_number', 'match_method', 'score', 'evidence', 'ran_lane', 'created_at'],
};
const UNIQUE = { activity_plan_matches: [['activity_id'], ['athlete_id', 'weekly_plan_id', 'workout_key']] };
const step = (m: number) => ({ order: 1, type: 'active', durationType: 'distance', durationValue: m, targetType: 'no_target' });
const week = (name: string) => normalizeParsedWorkouts({
  workouts: [10, 8, 12].map((k, day) => ({ dayOfWeek: day, name: `${name}${day}`, expectedDistanceM: k * 1000, steps: [step(k * 1000)] })),
}) as never;
const run = (id: string, day: string, km: number) => ({
  id, athlete_id: ATHLETE, start_time: `${day}T06:00:00Z`, distance: km * 1000, activity_name: 'Run', garmin_workout_id: null, provider_plan_id: null,
});
let db: ReturnType<typeof createMemoryDb>;
const ties = () => db.tables.activity_plan_matches as Array<Record<string, unknown>>;
const pairs = () => ties().map((r) => [r.activity_id, r.weekly_plan_id]).sort();
const sync = () => matchAthleteActivities(db.client, ATHLETE);

const own = (body = week('own'), id = OWN, status = 'pushed') => db.tables.weekly_plans.push({ id, week_start_date: W, athlete_id: ATHLETE, parsed_workouts: body, created_at: '2026-12-28T12:00:00Z', status });
/** An own week with one session, of the day after the days the runs here were on. */
const farAway = () => normalizeParsedWorkouts({ workouts: [{ dayOfWeek: 5, name: 'own5', expectedDistanceM: 21000, steps: [step(21000)] }] }) as never;

beforeEach(() => {
  resetProviderPlanProbe();
  h.on = true;
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T10:00:00Z') });
  db = createMemoryDb({ schema: SCHEMA, unique: UNIQUE });
  db.tables.groups.push({ id: 'g-2', name: 'דבוקה 2' });
  db.tables.athletes.push({ id: ATHLETE, group_id: 'g-2' });
  db.tables.weekly_plans.push({ id: CLUB, week_start_date: '2026-12-27', athlete_id: null, parsed_workouts: week('club'), created_at: '2026-12-26T00:00:00Z', status: 'pushed' });
  db.tables.athlete_activities.push(run('sun', '2026-12-27', 10));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('an own week published after its first run', () => {
  it('takes the run, on the same row, with what the runner said of it', async () => {
    await sync();
    const id = ties()[0].id;
    ties()[0].ran_lane = 1;
    own();
    await sync();
    expect(pairs()).toEqual([['sun', OWN]]);
    expect(ties()[0]).toMatchObject({ id, ran_lane: 1, match_method: 'auto' });
    expect(String(ties()[0].workout_key).startsWith('none:')).toBe(false);
    const after = JSON.stringify(ties());
    await sync();
    expect(JSON.stringify(ties())).toBe(after);
  });

  it('has no workout for it: the run is outside the plan', async () => {
    await sync();
    own(farAway());
    await sync();
    expect(ties()).toEqual([]);
  });

  it('has no workout for it, and the runner said which pack they ran with: their word and its tie stay', async () => {
    await sync();
    Object.assign(ties()[0], { ran_lane: 3 });
    const before = JSON.stringify(ties());
    own(farAway());
    await sync();
    await sync();
    expect(JSON.stringify(ties())).toBe(before);
  });

  it('off: it stays with the club', async () => {
    await sync();
    h.on = false;
    own();
    const before = JSON.stringify(ties());
    await sync();
    expect(JSON.stringify(ties())).toBe(before);
  });

  it('a tie a person made stays', async () => {
    await sync();
    ties()[0].match_method = 'manual';
    own();
    await sync();
    expect(pairs()).toEqual([['sun', CLUB]]);
  });

  it("a tie to another own plan stays, and so does one while the own week is a draft", async () => {
    await sync();
    own(week('own'), OWN, 'draft');
    await sync();
    expect(pairs()).toEqual([['sun', CLUB]]);
    db.tables.weekly_plans.pop();
    own(week('older'), 'p-older');
    ties()[0].weekly_plan_id = 'p-older';
    (db.tables.weekly_plans.at(-1) as Record<string, unknown>).created_at = '2026-12-27T00:00:00Z';
    own();
    await sync();
    expect(pairs()).toEqual([['sun', 'p-older']]);
  });

  it('a week before 27.12, and one that ended more than 7 days ago, stay as they are', async () => {
    await sync();
    own();
    vi.setSystemTime(new Date('2027-01-10T10:00:00Z'));
    await sync();
    expect(pairs()).toEqual([['sun', CLUB]]);
    vi.setSystemTime(new Date('2026-12-26T10:00:00Z'));
    for (const p of db.tables.weekly_plans as Array<Record<string, unknown>>) p.week_start_date = '2026-12-20';
    (db.tables.athlete_activities[0] as Record<string, unknown>).start_time = '2026-12-20T06:00:00Z';
    await sync();
    expect(pairs()).toEqual([['sun', CLUB]]);
  });

  it("the place is held by another run's row: each ends on its own workout", async () => {
    db.tables.athlete_activities.push(run('mon', '2026-12-28', 8));
    await sync();
    const keyOf = (id: string) => ties().find((t) => t.activity_id === id)!;
    const [sunKey, monKey] = [keyOf('sun').workout_key, keyOf('mon').workout_key];
    own();
    Object.assign(keyOf('mon'), { weekly_plan_id: OWN, workout_key: sunKey });
    await sync();
    expect(keyOf('sun')).toMatchObject({ weekly_plan_id: OWN, workout_key: sunKey });
    expect(keyOf('mon')).toMatchObject({ weekly_plan_id: OWN, workout_key: monKey });
  });
});

describe('a club workout that was run before its day', () => {
  /** Tuesday's club workout (12 km), run on Monday. */
  const early = async () => {
    db.tables.athlete_activities.splice(0);
    db.tables.athlete_activities.push(run('early', '2026-12-28', 12));
    vi.setSystemTime(new Date('2026-12-28T18:00:00Z'));
    await sync();
    expect(ties()).toMatchObject([{ activity_id: 'early', weekly_plan_id: CLUB }]);
    expect(String(ties()[0].workout_key)).toMatch(/^day-2-/);
    own();
  };

  it('keeps its tie until that day is over, and is the own week\'s at the sync after', async () => {
    await early();
    const before = JSON.stringify(ties());
    for (const now of ['2026-12-28T18:00:00Z', '2026-12-29T18:00:00Z']) {
      vi.setSystemTime(new Date(now));
      await sync();
      expect(JSON.stringify(ties()), now).toBe(before);
    }
    vi.setSystemTime(new Date('2026-12-30T06:00:00Z'));
    await sync();
    expect(pairs()).toEqual([['early', OWN]]);
  });

  it('was moved to a later day and is still on the watch: it waits for that day', async () => {
    await early();
    const delivery = { id: 'd', plan_id: CLUB, athlete_id: ATHLETE, workout_key: ties()[0].workout_key, workout_date: '2026-12-31', garmin_workout_id: null };
    db.tables.workout_deliveries.push(delivery);
    vi.setSystemTime(new Date('2026-12-30T06:00:00Z'));
    await sync();
    expect(pairs()).toEqual([['early', CLUB]]);
    vi.setSystemTime(new Date('2027-01-01T06:00:00Z'));
    await sync();
    expect(pairs()).toEqual([['early', OWN]]);
  });
});

describe('with the pack a run was graded by (migration 227)', () => {
  const columns = SCHEMA.activity_plan_matches;
  beforeAll(() => { SCHEMA.activity_plan_matches = [...columns, 'resolved_lane', 'lane_source']; });
  afterAll(() => { SCHEMA.activity_plan_matches = columns; });

  it('it was of the club\'s workout: worked out again, and what the runner said stays', async () => {
    await sync();
    Object.assign(ties()[0], { ran_lane: 1, resolved_lane: 2, lane_source: 'auto' });
    own();
    await sync();
    expect(ties()).toMatchObject([{ weekly_plan_id: OWN, ran_lane: 1, resolved_lane: null, lane_source: null }]);
  });
});

describe('another sync moved the row to the own week after this one read it', () => {
  /** This sync read the plans before the own week was published: at its first write the other one has just moved the row. */
  const movedAtFirstWrite = () => {
    const from = db.client.from.bind(db.client);
    let moved = false;
    db.client.from = ((t: string) => {
      const q = from(t) as unknown as Record<string, unknown>;
      if (t === 'activity_plan_matches') for (const op of ['update', 'delete']) {
        const real = (q[op] as (...a: unknown[]) => unknown).bind(q);
        q[op] = (...a: unknown[]) => {
          if (!moved) { moved = true; Object.assign(ties()[0], { weekly_plan_id: OWN, workout_key: 'day-0-part-1-own', ran_lane: 3, score: 77 }); }
          return real(...a);
        };
      }
      return q;
    }) as never;
    return () => moved;
  };
  const after = [{ activity_id: 'sun', weekly_plan_id: OWN, workout_key: 'day-0-part-1-own', ran_lane: 3, score: 77 }];

  it('a pairing this sync would change is not written over it', async () => {
    await sync();
    ties()[0].score = 1;
    const moved = movedAtFirstWrite();
    await sync();
    expect(moved()).toBe(true);
    expect(ties()).toMatchObject(after);
  });

  it('a pairing this sync would take off is not taken off', async () => {
    await sync();
    db.tables.athlete_activities[0].distance = 500;
    const moved = movedAtFirstWrite();
    await sync();
    expect(moved()).toBe(true);
    expect(ties()).toMatchObject(after);
  });
});

describe('a write that fails', () => {
  /** The nth write to the ties fails; every write after it too. */
  const failFrom = (n: number) => {
    const from = db.client.from.bind(db.client);
    let writes = 0;
    db.client.from = ((t: string) => {
      const q = from(t) as unknown as Record<string, unknown>;
      if (t === 'activity_plan_matches') for (const op of ['update', 'delete', 'insert']) {
        const real = (q[op] as (...a: unknown[]) => unknown).bind(q);
        q[op] = (...a: unknown[]) => {
          if (++writes < n) return real(...a);
          const no: Record<string, unknown> = {};
          for (const m of ['eq', 'in', 'neq', 'select']) no[m] = () => no;
          no.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok);
          return no;
        };
      }
      return q;
    }) as never;
    return () => { db.client.from = from; };
  };

  it.each([1, 2, 3, 4, 5, 6])('the place is held by another run, from write %i on: no run is ever on no workout', async (n) => {
    db.tables.athlete_activities.push(run('mon', '2026-12-28', 8));
    await sync();
    const of = (id: string) => ties().find((t) => t.activity_id === id)!;
    const sunKey = of('sun').workout_key;
    own();
    Object.assign(of('mon'), { weekly_plan_id: OWN, workout_key: sunKey });
    const back = failFrom(n);
    await sync().catch(() => {});
    back();
    expect(ties()).toHaveLength(2);
    expect(ties().some((t) => String(t.workout_key).startsWith('none:'))).toBe(false);
    await sync();
    expect(pairs()).toEqual([['mon', OWN], ['sun', OWN]]);
    expect(of('sun').workout_key).toBe(sunKey);
  });

  it.each([1, 2, 3])('from write %i on: the run still has its one tie, and the next sync finishes', async (n) => {
    await sync();
    own();
    // This table is without migration 227: the first write is refused for that, and the second moves the row.
    const back = failFrom(n);
    await sync().catch(() => {});
    back();
    expect(ties()).toHaveLength(1);
    expect(pairs()).toEqual([['sun', n < 3 ? CLUB : OWN]]);
    expect(String(ties()[0].workout_key).startsWith('none:')).toBe(false);
    await sync();
    expect(pairs()).toEqual([['sun', OWN]]);
  });
});
