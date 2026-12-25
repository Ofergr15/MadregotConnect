import { beforeEach, describe, expect, it, vi } from 'vitest';
import { failingReads } from './helpers/failing-reads';
import { createMemoryDb } from './helpers/memory-db';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { COACH_ID } from '@/lib/constants';

/**
 * R119-05: GET /api/watch/changes when what is on the watches was not read. "No days changed" is what a coach reads as
 * "the watches are up to date", so a failed read is an error.
 */

let db = createMemoryDb({ schema: {} });
let fails = '';
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => failingReads(db.client as never, (table) => table === fails) }));
vi.mock('@/lib/auth/require-content-staff', () => ({ requireContentStaff: async () => ({ denied: null }) }));
const { packCopies } = await import('@/lib/plans/pack-copies');
const { GET } = await import('@/app/api/watch/changes/route');

const WEEK = addDaysToDateStr(planWeekStartOf(israelToday()), 7);
const PLAN = 'plan';
const read = async () => {
  const res = await GET(new Request(`http://x/api/watch/changes?planId=${PLAN}`));
  return { status: res.status, body: await res.json() };
};

beforeEach(() => {
  fails = '';
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({ schema: {
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status'],
    workout_deliveries: ['id', 'plan_id', 'athlete_id', 'workout_date', 'workout_data', 'workout_key', 'status', 'created_at'],
    athletes: ['id', 'group_id'],
    groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
  } });
  const step = { order: 1, type: 'active', durationType: 'time', durationValue: 1200, targetType: 'no_target' };
  const parsed = { workouts: [{ dayOfWeek: 0, name: 'easy', steps: [step] }] };
  db.tables.weekly_plans.push({ id: PLAN, coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'pushed', parsed_workouts: parsed });
  db.tables.athletes.push({ id: 'r1', group_id: null });
  db.tables.workout_deliveries.push({ id: 'd1', plan_id: PLAN, athlete_id: 'r1', workout_date: WEEK, workout_key: packCopies(parsed)!.group2.workouts[0].workoutKey, workout_data: { workoutName: 'the old one' }, status: 'success', created_at: '2026-12-01T00:00:00Z' });
});

describe('what the watches hold', () => {
  it('all read: the changed day and who holds the old one', async () => {
    const { status, body } = await read();
    expect(status).toBe(200);
    expect(body.staleAthletes).toEqual(['r1']);
  });

  it.each(['weekly_plans', 'workout_deliveries', 'athletes'])('%s not read: an error, not "nothing changed"', async (table) => {
    fails = table;
    const { status, body } = await read();
    expect(status).toBe(500);
    expect(body).not.toHaveProperty('days');
  });
});
