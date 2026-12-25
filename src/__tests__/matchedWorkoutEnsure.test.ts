// lib/plans/matched-workout — ensureMatchedWorkout: the planned session a run was
// matched to. Stored match first, then a matcher run + re-read, then an in-memory
// computation; view-as (readOnly) never persists. Rows live in helpers/memory-db;
// the matcher and the computed match are stubbed at the module boundary
// (isMissingMatchesTable stays real). clipboard.ts runs for real.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedWorkout } from '@/lib/ai/types';
import { createMemoryDb } from './helpers/memory-db';

const matchAthleteActivities = vi.fn<(...a: unknown[]) => Promise<unknown>>();
const findComputedActivityMatch = vi.fn<(...a: unknown[]) => Promise<unknown>>();
vi.mock('@/lib/plans/match-athlete-activities', async (orig) => ({
  ...(await orig<object>()),
  matchAthleteActivities: (...a: unknown[]) => matchAthleteActivities(...a),
  findComputedActivityMatch: (...a: unknown[]) => findComputedActivityMatch(...a),
}));

const { ensureMatchedWorkout } = await import('@/lib/plans/matched-workout');
const { workoutToClipboardText } = await import('@/lib/plans/clipboard');

const SCHEMA = {
  activity_plan_matches: ['activity_id', 'weekly_plan_id', 'workout_key', 'group_number', 'match_method', 'score'],
  weekly_plans: ['id', 'parsed_workouts', 'athlete_id', 'week_start_date'],
};
const ACTIVITY = 'act-1';
const ATHLETE = 'ath-1';
const PLAN = 'plan-1';

function workout(key: string, over: Partial<ParsedWorkout> = {}): ParsedWorkout {
  return {
    dayOfWeek: 2,
    name: `Session ${key}`,
    workoutKey: key,
    steps: [
      { order: 1, type: 'warmup', durationType: 'distance', durationValue: 2000, targetType: 'no_target' },
      { order: 2, type: 'interval', durationType: 'distance', durationValue: 5000, targetType: 'pace', targetZone: 'tempo' },
    ],
    ...over,
  } as ParsedWorkout;
}

let db: ReturnType<typeof createMemoryDb>;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  db = createMemoryDb({ schema: SCHEMA });
  matchAthleteActivities.mockReset().mockResolvedValue(undefined);
  findComputedActivityMatch.mockReset().mockResolvedValue(null);
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

function storeMatch(over: Record<string, unknown> = {}) {
  db.tables.activity_plan_matches.push({
    activity_id: ACTIVITY, weekly_plan_id: PLAN, workout_key: 'day-2-part-1-single',
    group_number: 2, match_method: 'auto', score: '0.82', ...over,
  });
}

describe('ensureMatchedWorkout: stored match', () => {
  it('reads the grouped plan for the matched group and returns the workout', async () => {
    const w = workout('day-2-part-1-single', { clipboardText: 'coach text', clipboardImageUrl: 'https://img/x.png' });
    db.tables.weekly_plans.push({
      id: PLAN,
      parsed_workouts: { group1: { workouts: [workout('day-2-part-1-single', { name: 'wrong group' })] }, group2: { workouts: [w] }, group3: { workouts: [] } },
    });
    storeMatch();
    const got = await ensureMatchedWorkout(db.client, ACTIVITY, ATHLETE);
    expect(got).toMatchObject({
      weeklyPlanId: PLAN, workoutKey: 'day-2-part-1-single', groupNumber: 2, matchMethod: 'auto',
      score: 0.82, plannedText: 'coach text', clipboardImageUrl: 'https://img/x.png',
    });
    expect(got!.workout).toBe(w);
    expect(got!.plannedWorkout.title).toBe(w.name);
    expect(got!.plannedWorkout.prompt).toBe('coach text');
    expect(got!.plannedWorkout.source).toEqual({ weeklyPlanId: PLAN, workoutKey: 'day-2-part-1-single', groupNumber: 2, matchMethod: 'auto', matchScore: 0.82 });
    expect((got!.plannedWorkout as unknown as { structured: unknown }).structured).toBe(w);
    expect(matchAthleteActivities).not.toHaveBeenCalled();
    expect(findComputedActivityMatch).not.toHaveBeenCalled();
  });

  it('falls back to a flat (ungrouped) plan', async () => {
    db.tables.weekly_plans.push({ id: PLAN, parsed_workouts: { workouts: [workout('day-2-part-1-single')] } });
    storeMatch({ group_number: 3 });
    const got = await ensureMatchedWorkout(db.client, ACTIVITY, ATHLETE);
    expect(got?.workoutKey).toBe('day-2-part-1-single');
    expect(got?.groupNumber).toBe(3);
  });

  it('builds the planned text from the steps when the workout has no clipboard text', async () => {
    const w = workout('day-2-part-1-single');
    db.tables.weekly_plans.push({ id: PLAN, parsed_workouts: { workouts: [w] } });
    storeMatch();
    const got = await ensureMatchedWorkout(db.client, ACTIVITY, ATHLETE);
    expect(got?.plannedText).toBe(workoutToClipboardText(w));
    expect(got?.plannedWorkout.prompt).toBe(got?.plannedText);
    expect(got?.clipboardImageUrl).toBeNull();
    expect(got?.plannedWorkout.segments).toHaveLength(2);
  });

  it('keeps a null score null (not 0)', async () => {
    db.tables.weekly_plans.push({ id: PLAN, parsed_workouts: { workouts: [workout('day-2-part-1-single')] } });
    storeMatch({ score: null, match_method: 'manual' });
    const got = await ensureMatchedWorkout(db.client, ACTIVITY, ATHLETE);
    expect(got?.score).toBeNull();
    expect(got?.matchMethod).toBe('manual');
    expect((got?.plannedWorkout.source as Record<string, unknown>).matchScore).toBeNull();
  });

  it('a score of 0 stays 0', async () => {
    db.tables.weekly_plans.push({ id: PLAN, parsed_workouts: { workouts: [workout('day-2-part-1-single')] } });
    storeMatch({ score: 0 });
    expect((await ensureMatchedWorkout(db.client, ACTIVITY, ATHLETE))?.score).toBe(0);
  });
});

describe('ensureMatchedWorkout: nothing stored', () => {
  it('runs the matcher for the athlete, then answers from the persisted row', async () => {
    db.tables.weekly_plans.push({ id: PLAN, parsed_workouts: { workouts: [workout('day-2-part-1-single')] } });
    matchAthleteActivities.mockImplementation(async () => { storeMatch(); });
    const got = await ensureMatchedWorkout(db.client, ACTIVITY, ATHLETE);
    expect(matchAthleteActivities).toHaveBeenCalledWith(db.client, ATHLETE);
    expect(got?.workoutKey).toBe('day-2-part-1-single');
    expect(findComputedActivityMatch).not.toHaveBeenCalled();
  });

  it('computes in memory when the matcher persisted nothing', async () => {
    const w = workout('day-4-part-1-single');
    findComputedActivityMatch.mockResolvedValue({ weeklyPlanId: 'p9', workoutKey: 'day-4-part-1-single', groupNumber: 1, score: 0.7, matchMethod: 'garmin_workout', workout: w });
    const got = await ensureMatchedWorkout(db.client, ACTIVITY, ATHLETE);
    expect(findComputedActivityMatch).toHaveBeenCalledWith(db.client, ACTIVITY, ATHLETE);
    expect(got).toMatchObject({ weeklyPlanId: 'p9', workoutKey: 'day-4-part-1-single', groupNumber: 1, score: 0.7, matchMethod: 'garmin_workout' });
    // the computed method is reported as-is, not as a guess
    expect((got!.plannedWorkout.source as Record<string, unknown>).matchMethod).toBe('garmin_workout');
    expect(got!.plannedText).toBe(workoutToClipboardText(w));
  });

  it('answers null when nothing matches anywhere', async () => {
    await expect(ensureMatchedWorkout(db.client, ACTIVITY, ATHLETE)).resolves.toBeNull();
    expect(matchAthleteActivities).toHaveBeenCalledTimes(1);
    expect(findComputedActivityMatch).toHaveBeenCalledTimes(1);
  });

  it('treats a match whose plan row is gone as no match', async () => {
    storeMatch();
    await expect(ensureMatchedWorkout(db.client, ACTIVITY, ATHLETE)).resolves.toBeNull();
    expect(matchAthleteActivities).toHaveBeenCalled();
  });

  it('treats a match whose workout key is not in the plan as no match', async () => {
    db.tables.weekly_plans.push({ id: PLAN, parsed_workouts: { workouts: [workout('day-6-part-1-single')] } });
    storeMatch();
    await expect(ensureMatchedWorkout(db.client, ACTIVITY, ATHLETE)).resolves.toBeNull();
  });

  it('treats a grouped plan without the matched group and without flat workouts as no match', async () => {
    db.tables.weekly_plans.push({ id: PLAN, parsed_workouts: { group1: { workouts: [workout('day-2-part-1-single')] } } });
    storeMatch({ group_number: 3 });
    await expect(ensureMatchedWorkout(db.client, ACTIVITY, ATHLETE)).resolves.toBeNull();
  });

  it('treats null parsed_workouts as no match', async () => {
    db.tables.weekly_plans.push({ id: PLAN, parsed_workouts: null });
    storeMatch();
    await expect(ensureMatchedWorkout(db.client, ACTIVITY, ATHLETE)).resolves.toBeNull();
  });
});

describe('ensureMatchedWorkout: readOnly (view-as)', () => {
  it('answers a stored match without running the matcher', async () => {
    db.tables.weekly_plans.push({ id: PLAN, parsed_workouts: { workouts: [workout('day-2-part-1-single')] } });
    storeMatch();
    const got = await ensureMatchedWorkout(db.client, ACTIVITY, ATHLETE, { readOnly: true });
    expect(got?.workoutKey).toBe('day-2-part-1-single');
    expect(matchAthleteActivities).not.toHaveBeenCalled();
  });

  it('computes in memory and persists nothing when nothing is stored', async () => {
    findComputedActivityMatch.mockResolvedValue({ weeklyPlanId: 'p2', workoutKey: 'k', groupNumber: 2, score: 0.5, matchMethod: 'auto', workout: workout('k') });
    const got = await ensureMatchedWorkout(db.client, ACTIVITY, ATHLETE, { readOnly: true });
    expect(got?.workoutKey).toBe('k');
    expect(matchAthleteActivities).not.toHaveBeenCalled();
    expect(db.log.filter((l) => l.op !== 'select')).toEqual([]);
  });
});

describe('ensureMatchedWorkout: errors', () => {
  it('missing activity_plan_matches table: computes, without a warning', async () => {
    db = createMemoryDb({ schema: { weekly_plans: SCHEMA.weekly_plans } });
    findComputedActivityMatch.mockResolvedValue({ weeklyPlanId: 'p', workoutKey: 'k', groupNumber: 1, score: 1, matchMethod: 'auto', workout: workout('k') });
    const got = await ensureMatchedWorkout(db.client, ACTIVITY, ATHLETE);
    expect(got?.workoutKey).toBe('k');
    expect(matchAthleteActivities).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('a stored match whose plan was not read: throws, though one can be computed, and the matcher does not run', async () => {
    db = createMemoryDb({ schema: { ...SCHEMA, weekly_plans: ['id'] } }); // parsed_workouts missing → 42703
    storeMatch();
    findComputedActivityMatch.mockResolvedValue({ weeklyPlanId: 'p', workoutKey: 'k', groupNumber: 1, score: 1, matchMethod: 'auto', workout: workout('k') });
    await expect(ensureMatchedWorkout(db.client, ACTIVITY, ATHLETE)).rejects.toMatchObject({ code: '42703' });
    expect(matchAthleteActivities).not.toHaveBeenCalled();
  });

  it('a matcher failure: warns, then computes', async () => {
    matchAthleteActivities.mockRejectedValue(new Error('matcher down'));
    findComputedActivityMatch.mockResolvedValue({ weeklyPlanId: 'p', workoutKey: 'k', groupNumber: 1, score: 1, matchMethod: 'auto', workout: workout('k') });
    expect((await ensureMatchedWorkout(db.client, ACTIVITY, ATHLETE))?.workoutKey).toBe('k');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('a matcher failure that is the missing-table error: no warning', async () => {
    matchAthleteActivities.mockRejectedValue({ code: 'PGRST205', message: 'Could not find the table' });
    await expect(ensureMatchedWorkout(db.client, ACTIVITY, ATHLETE)).resolves.toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it('matcher and computation both fail: warns of the matcher, throws the computation', async () => {
    matchAthleteActivities.mockRejectedValue(new Error('matcher down'));
    findComputedActivityMatch.mockRejectedValue(new Error('compute down'));
    await expect(ensureMatchedWorkout(db.client, ACTIVITY, ATHLETE)).rejects.toThrow('compute down');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain(`Matcher for ${ACTIVITY} skipped`);
  });

  it('no stored match, and only the matcher failed: null', async () => {
    matchAthleteActivities.mockRejectedValue(new Error('matcher down'));
    await expect(ensureMatchedWorkout(db.client, ACTIVITY, ATHLETE)).resolves.toBeNull();
  });

  it('readOnly computation failure: throws', async () => {
    findComputedActivityMatch.mockRejectedValue(new Error('compute down'));
    await expect(ensureMatchedWorkout(db.client, ACTIVITY, ATHLETE, { readOnly: true })).rejects.toThrow('compute down');
    expect(matchAthleteActivities).not.toHaveBeenCalled();
    expect(findComputedActivityMatch).toHaveBeenCalledTimes(1);
  });
});
