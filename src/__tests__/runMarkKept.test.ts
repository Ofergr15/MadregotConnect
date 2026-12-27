import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { matchAthleteActivities, resetProviderPlanProbe } from '@/lib/plans/match-athlete-activities';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';

/**
 * R128-04: "I ran with pack N" lives on the run's pairing row, and each sync deleted the week's rows and wrote them again.
 * A read or a write that failed in between lost the runner's own word. Synthetic people only.
 */
const TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' };
const ATHLETE = 'a-1', PLAN = 'p-1', T = 'activity_plan_matches';
const COLS = ['id', 'activity_id', 'athlete_id', 'weekly_plan_id', 'workout_key', 'group_number', 'match_method', 'score', 'evidence', 'created_at'];
const LANES = ['ran_lane', 'resolved_lane', 'lane_source'];
const step = (m: number) => ({ order: 1, type: 'active', durationType: 'distance', durationValue: m, targetType: 'no_target' });
const week = (kms: number[]) => normalizeParsedWorkouts({ workouts: kms.map((k, day) => ({ dayOfWeek: day, name: `w${day}`, expectedDistanceM: k * 1000, steps: [step(k * 1000)] })) }) as any;
const run = (id: string, day: string, km: number) => ({ id, athlete_id: ATHLETE, start_time: `${day}T06:00:00Z`, distance: km * 1000, activity_name: 'Run', garmin_workout_id: null, provider_plan_id: null });

let db: ReturnType<typeof createMemoryDb>;
type Q = { table: string; op: string; columns?: string; filters: string[]; payload: any };
let fail: (q: Q) => boolean = () => false;
const rows = () => db.tables[T] as any[];
const of = (id: string) => rows().find((r) => r.activity_id === id);
const sync = () => matchAthleteActivities(db.client, ATHLETE);
const writes = () => db.log.filter((q) => q.table === T && q.op !== 'select').map((q) => q.op);

function world(lanes = LANES) {
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'group_id'], groups: ['id', 'name'],
      weekly_plans: ['id', 'week_start_date', 'athlete_id', 'parsed_workouts', 'created_at', 'status'],
      athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'activity_name', 'garmin_workout_id', 'provider_plan_id', 'created_at'],
      workout_deliveries: ['id', 'plan_id', 'athlete_id', 'garmin_workout_id', 'workout_key', 'device_confirmed_at', 'provider', 'provider_plan_id', 'created_at'],
      [T]: [...COLS, ...lanes],
    },
    unique: { [T]: [['activity_id'], ['athlete_id', 'weekly_plan_id', 'workout_key']] },
    fail: (q) => (fail(q as Q) ? TIMEOUT : null),
  });
  db.tables.groups.push({ id: 'g-2', name: 'דבוקה 2' });
  db.tables.athletes.push({ id: ATHLETE, group_id: 'g-2' });
  db.tables.weekly_plans.push({ id: PLAN, week_start_date: '2026-09-27', athlete_id: null, parsed_workouts: week([10, 8, 12]), created_at: '2026-09-26T00:00:00Z', status: 'pushed' });
  db.tables.athlete_activities.push(run('sun', '2026-09-27', 10), run('mon', '2026-09-28', 8));
}
/** Two runs paired, and the runner said that Monday's was with pack 3. */
async function marked() {
  await sync();
  expect(rows()).toHaveLength(2);
  of('mon').ran_lane = 3;
  db.log.length = 0;
}

beforeEach(() => {
  resetProviderPlanProbe(); fail = () => false;
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-09-30T10:00:00Z') });
  world();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the runner\'s own "with pack N"', () => {
  it('stays through a sync that finds the same runs, and nothing is deleted or written again', async () => {
    await marked();
    const before = JSON.stringify(rows());
    expect(await sync()).toEqual({ matched: 2, plans: 1 });
    expect(rows().map(({ resolved_lane: _r, lane_source: _l, ...r }) => r)).toEqual(JSON.parse(before));
    expect(writes()).toEqual(['update']);
  });

  it('stays when a new run comes in, which is paired too', async () => {
    await marked();
    db.tables.athlete_activities.push(run('tue', '2026-09-29', 12));
    expect(await sync()).toEqual({ matched: 3, plans: 1 });
    expect(of('mon').ran_lane).toBe(3);
    expect(of('tue')).toBeTruthy();
  });

  it.each<[string, (q: Q) => boolean]>([
    ...[1, 2, 3, 4].map((n): [string, (q: Q) => boolean] => { let i = 0; return [`read ${n} of the pairings`, (q) => q.table === T && q.op === 'select' && ++i === n]; }),
    ['the record of what was sent', (q) => q.table === 'workout_deliveries'],
    ['a delete', (q) => q.table === T && q.op === 'delete'],
    ['the new run\'s insert', (q) => q.table === T && q.op === 'insert'],
    ['an update', (q) => q.table === T && q.op === 'update'],
  ])('stays when this fails: %s', async (_what, f) => {
    await marked();
    db.tables.athlete_activities.push(run('tue', '2026-09-29', 12));
    fail = f;
    await sync().catch(() => {});
    expect(of('mon')).toMatchObject({ ran_lane: 3, weekly_plan_id: PLAN });
    fail = () => false;
    expect(await sync()).toEqual({ matched: 3, plans: 1 });
    expect(of('mon').ran_lane).toBe(3);
  });

  it('two runs change places in the week: each keeps its mark, also when a write fails half way', async () => {
    await marked();
    const [a, b] = [of('sun').workout_key, of('mon').workout_key];
    Object.assign(of('sun'), { workout_key: 'tmp', ran_lane: 1 }); of('mon').workout_key = a; of('sun').workout_key = b;
    let n = 0;
    fail = (q) => q.table === T && q.op === 'update' && 'score' in q.payload && ++n === 2;
    await expect(sync()).rejects.toBeTruthy();
    expect([of('sun').ran_lane, of('mon').ran_lane]).toEqual([1, 3]);
    fail = () => false;
    await sync();
    expect([of('sun'), of('mon')].map((r) => [r.workout_key, r.ran_lane])).toEqual([[a, 1], [b, 3]]);
  });
});

it('the pack a run was graded by is worked out again after a sync, as before', async () => {
  await marked();
  Object.assign(of('sun'), { resolved_lane: 2, lane_source: 'watch' });
  await sync();
  expect(of('sun')).toMatchObject({ resolved_lane: null, lane_source: null });
});

it('a run that is gone from the week loses its row; a coach\'s own pairing is not touched', async () => {
  await marked();
  of('mon').match_method = 'manual';
  const manual = JSON.stringify(of('mon'));
  db.tables.athlete_activities = db.tables.athlete_activities.filter((r) => r.id !== 'sun');
  await sync();
  expect(rows()).toHaveLength(1);
  expect(JSON.stringify(of('mon'))).toBe(manual);
});

it('the plan changed: the row is brought to it in place', async () => {
  await marked();
  const id = of('mon').id;
  of('mon').score = 1; of('mon').group_number = 1;
  await sync();
  expect(of('mon')).toMatchObject({ id, ran_lane: 3, group_number: 2 });
  expect(of('mon').score).toBeGreaterThan(1);
});

it('a database without migrations 221 and 227 pairs as before', async () => {
  world([]);
  await sync();
  expect(await sync()).toEqual({ matched: 2, plans: 1 });
  expect(rows()).toHaveLength(2);
});
