import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedWorkout } from '@/lib/ai/types';
import { matchActivityParts } from '@/lib/plans/activity-matcher';
import { matchAthleteActivities, resetProviderPlanProbe } from '@/lib/plans/match-athlete-activities';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb } from './helpers/memory-db';

/** `match_by_hour` (item 143): a day of a morning and an evening workout, and which of them a run was. */
const step = (m: number) => ({ order: 1, type: 'active', durationType: 'distance', durationValue: m, targetType: 'no_target' });
const day = (list: Array<[string | undefined, number]>, name = 'run') => (normalizeParsedWorkouts({
  workouts: list.map(([partKind, km], i) => ({ dayOfWeek: 2, name: `${name} ${i}`, partKind, partIndex: i + 1, steps: [step(km * 1000)] })),
}) as unknown as { workouts: ParsedWorkout[] }).workouts;
const run = (id: string, hour: string, km: number) => ({ id, start_time: `2026-12-29T${hour}:00Z`, distance: km * 1000, activity_name: 'Run' });
const who = (runs: ReturnType<typeof run>[], plan: ParsedWorkout[], byHour = true) =>
  Object.fromEntries(matchActivityParts(runs, plan, 45, { week: plan, byHour }).map((m) => [m.activityId, plan.findIndex((w) => w.workoutKey === m.workoutKey)]));

describe('a run and the hour it began', () => {
  const same = day([['morning', 8], ['evening', 8]]);
  it('only the evening one was run: it is the evening one, and before the switch it was the morning one', () => {
    expect(who([run('pm', '18:30', 8)], same, false)).toEqual({ pm: 0 });
    expect(who([run('pm', '18:30', 8)], same)).toEqual({ pm: 1 });
    expect(who([run('am', '06:00', 8)], same)).toEqual({ am: 0 });
  });
  it('both were run: each its own, no run twice', () => {
    expect(who([run('pm', '19:00', 8.1), run('am', '06:00', 7.9)], same)).toEqual({ am: 0, pm: 1 });
  });
  it('run in the other order: the length says which, not the hour', () => {
    const plan = day([['morning', 5], ['evening', 12]]);
    expect(who([run('am', '06:00', 12), run('pm', '19:00', 5)], plan)).toEqual({ am: 1, pm: 0 });
  });
  it('one run, clearly the length of the other half: still that one', () => {
    expect(who([run('pm', '19:00', 10)], day([['morning', 10], ['evening', 8]]))).toEqual({ pm: 0 });
  });
  it('the middle of the day says nothing: as before', () => {
    for (const hour of ['12:00', '15:59']) expect(who([run('noon', hour, 8)], same)).toEqual(who([run('noon', hour, 8)], same, false));
  });
  it('a run that was matched is still matched: the hour only chooses', () => {
    const plan = day([['morning', 10], ['evening', 3]]);
    expect(who([run('pm', '19:00', 9)], plan, false)).toEqual({ pm: 0 });
    expect(who([run('pm', '19:00', 9)], plan)).toEqual({ pm: 0 });
  });
  it('a first one saved as single or main beside an evening is the morning; parts of one practice have no half', () => {
    expect(who([run('pm', '19:00', 8)], day([['single', 8], ['evening', 8]]))).toEqual({ pm: 1 });
    expect(who([run('pm', '19:00', 2)], day([['warmup', 2], ['main', 8], ['cooldown', 2]]))).toEqual({ pm: 0 });
    expect(who([run('pm', '19:00', 8)], day([['main', 8], ['main', 8]]))).toEqual({ pm: 0 });
  });
});

const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
describe('from when', () => {
  const WEEK = '2026-12-27', KEYS = day([['morning', 8], ['evening', 8]]).map((w) => w.workoutKey);
  let db: ReturnType<typeof createMemoryDb>;
  beforeEach(() => {
    resetProviderPlanProbe();
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T10:00:00Z') });
    db = createMemoryDb({ schema: SCHEMA, unique: { activity_plan_matches: [['activity_id'], ['athlete_id', 'weekly_plan_id', 'workout_key']] } });
    db.tables.groups.push({ id: 'g-1', name: 'דבוקה 1' });
    db.tables.athletes.push({ id: 'a-1', group_id: 'g-1' });
    db.tables.weekly_plans.push({ id: 'p-1', week_start_date: WEEK, athlete_id: null, parsed_workouts: { workouts: day([['morning', 8], ['evening', 8]]) }, created_at: '2026-12-26T00:00:00Z', status: 'pushed' });
    db.tables.athlete_activities.push({ ...run('pm', '18:30', 8), athlete_id: 'a-1', garmin_workout_id: null, provider_plan_id: null });
  });
  afterEach(() => { vi.useRealTimers(); });
  const switched = (set_at: string) => db.tables.feature_enablements.push({ id: 's', feature: 'match_by_hour', scope_type: 'club', scope_id: '*', enabled: true, set_at });
  const sync = async () => { await matchAthleteActivities(db.client as never, 'a-1'); return db.tables.activity_plan_matches.map((m) => m.workout_key); };

  it('off: the morning one, as before', async () => { expect(await sync()).toEqual([KEYS[0]]); });
  it('on before the week began: the evening one', async () => { switched('2026-12-25T10:00:00Z'); expect(await sync()).toEqual([KEYS[1]]); });
  it('turned on in the middle of the week: this week stays as people saw it', async () => { switched('2026-12-28T10:00:00Z'); expect(await sync()).toEqual([KEYS[0]]); });
  it('a match made by hand stays', async () => {
    switched('2026-12-25T10:00:00Z');
    db.tables.activity_plan_matches.push({ id: 'm', activity_id: 'pm', athlete_id: 'a-1', weekly_plan_id: 'p-1', workout_key: KEYS[0], group_number: 1, match_method: 'manual', score: 100 });
    expect(await sync()).toEqual([KEYS[0]]);
  });
});
