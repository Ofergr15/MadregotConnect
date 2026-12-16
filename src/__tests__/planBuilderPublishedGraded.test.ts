import { describe, expect, it } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { matchAthleteActivities } from '@/lib/plans/match-athlete-activities';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';

/**
 * The plan builder publishes a week as status 'published' (lib/plan-builder/server.ts),
 * while every reader that judges a run read only 'pushed' / 'partial'. So the week
 * showed on the home screen and no run in it was ever matched: no ring on the feed,
 * "no plan" on the run, nothing in adherence. A draft must still be skipped.
 */
const ATHLETE = 'a-1';
const SCHEMA = {
  athletes: ['id', 'group_id'],
  groups: ['id', 'name'],
  weekly_plans: ['id', 'week_start_date', 'athlete_id', 'parsed_workouts', 'created_at', 'status'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'activity_name', 'garmin_workout_id', 'provider_plan_id', 'created_at'],
  workout_deliveries: ['id', 'plan_id', 'athlete_id', 'garmin_workout_id', 'workout_key', 'device_confirmed_at', 'provider', 'provider_plan_id', 'created_at'],
  activity_plan_matches: ['id', 'activity_id', 'athlete_id', 'weekly_plan_id', 'workout_key', 'group_number', 'match_method', 'score', 'evidence', 'created_at'],
};
const step = (m: number) => ({ order: 1, type: 'active', durationType: 'distance', durationValue: m, targetType: 'no_target' });
const week = () => ({ workouts: [10, 8, 12].map((k, day) => ({ dayOfWeek: day, name: `d${day}`, expectedDistanceM: k * 1000, steps: [step(k * 1000)] })) });

function seed(status: string) {
  const db = createMemoryDb({ schema: SCHEMA });
  db.tables.athletes.push({ id: ATHLETE, group_id: null });
  db.tables.weekly_plans.push({
    id: 'p-1', week_start_date: '2026-09-27', athlete_id: null,
    parsed_workouts: normalizeParsedWorkouts(week()) as any, created_at: '2026-09-26T00:00:00Z', status,
  });
  // Monday's 8 km, run as planned.
  db.tables.athlete_activities.push({ id: 'run', athlete_id: ATHLETE, start_time: '2026-09-28T06:00:00Z', distance: 8000, activity_name: 'Run', garmin_workout_id: null, provider_plan_id: null });
  return db;
}

describe('a week published from the plan builder is graded', () => {
  it('counts as a published plan', () => {
    expect(PLAN_STATUSES).toContain('published');
    expect(PLAN_STATUSES).not.toContain('draft');
  });

  it('matches a run on that week', async () => {
    const db = seed('published');
    await matchAthleteActivities(db.client, ATHLETE);
    expect(db.tables.activity_plan_matches.map((r: any) => r.activity_id)).toEqual(['run']);
  });

  it('still never matches a draft', async () => {
    const db = seed('draft');
    await matchAthleteActivities(db.client, ATHLETE);
    expect(db.tables.activity_plan_matches).toEqual([]);
  });
});
