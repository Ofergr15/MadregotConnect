import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { loadPackLane, packLaneOf, packWorkouts } from '@/lib/groups/pack-lane';

/**
 * Which of a club week's three lists is a pack's: by the marathon goals, as on the watch. By the name alone a renamed
 * pack read pack 1's week.
 */

const pack = (id: string, name: string | null, goal: string | null = null) => ({ id, name, pace_profile: goal ? { marathonGoal: goal } : null });
const lanes = (groups: ReturnType<typeof pack>[], testOnly: string[] = []) => groups.map((g) => packLaneOf(groups, new Set(testOnly), g.id));
const byGoal = (lane: number) => ({ lane, byGoal: true });
const byName = (lane: number) => ({ lane, byGoal: false });

describe('packLaneOf', () => {
  it('the three live packs', () => {
    expect(lanes([pack('a', 'SUB 2:30', 'SUB 2:30'), pack('b', 'SUB 2:35', 'SUB 2:35'), pack('c', 'SUB 2:45', 'SUB 2:45')])).toEqual([byGoal(1), byGoal(2), byGoal(3)]);
  });
  it('the goal decides, not the name, the order of the rows or a number that is not a pack', () => {
    expect(lanes([pack('c', 'Group 1', 'SUB 2:45'), pack('a', 'הארנבות', 'SUB 2:30'), pack('b', 'SUB 2:40', 'SUB 2:35')])).toEqual([byGoal(3), byGoal(1), byGoal(2)]);
  });
  it('goals not clear: the number in the name, when the watch gets that list too', () => {
    expect(lanes([pack('a', 'Group 1'), pack('b', 'דבוקה 2'), pack('c', 'הארנבות')])).toEqual([byName(1), byName(2), null]);
    // One goal missing: the watch puts that pack last, so no name can be trusted.
    expect(lanes([pack('a', 'Group 1'), pack('b', 'Group 2', '2:35'), pack('c', 'Group 3', '2:45')])).toEqual([null, null, null]);
  });
  it('a fourth pack is not one of the three, and the review group is no pack', () => {
    const three = [pack('a', 'SUB 2:30', '2:30'), pack('b', 'SUB 2:35', '2:35'), pack('c', 'SUB 2:45', '2:45')];
    expect(lanes([...three, pack('d', 'SUB 3', '3:00')])).toEqual([byName(1), byName(2), byName(3), null]);
    expect(lanes([...three, pack('r', 'App Review', '2:20')], ['r'])).toEqual([byGoal(1), byGoal(2), byGoal(3), byName(2)]);
    expect(packLaneOf(three, new Set(), 'nobody')).toBeNull();
  });
});

const WEEK = '2026-12-20';
const w = (dayOfWeek: number, workoutName: string) => ({ dayOfWeek, workoutName, steps: [] });
const PER_PACK = { group1: { workouts: [w(3, 'one')] }, group2: { workouts: [w(2, 'two')] }, group3: { workouts: [w(2, 'three')] } };
let db: ReturnType<typeof createMemoryDb>;
let broken = '';
const seed = (groups: ReturnType<typeof pack>[]) => {
  broken = '';
  db = createMemoryDb({
    schema: {
      groups: ['id', 'name', 'coach_id', 'pace_profile', 'created_at'],
      athletes: ['id', 'is_test_account', 'group_id', 'status'],
      pack_attendance: ['pack_id', 'session_date', 'athlete_id', 'status', 'source', 'watch_note'],
      day_sessions: ['session_date', 'start_time', 'place', 'title', 'pack_paces', 'published_at'],
      weekly_plans: ['id', 'athlete_id', 'week_start_date', 'status', 'parsed_workouts', 'created_at'],
      athlete_activities: ['id', 'athlete_id', 'start_time', 'distance'],
    },
    fail: (q) => (q.table === broken ? { message: 'down' } : null),
  });
  groups.forEach((g, i) => db.tables.groups.push({ ...g, coach_id: COACH_ID, created_at: `2026-01-0${i + 1}` }));
  db.tables.weekly_plans.push({ id: 'p', athlete_id: null, week_start_date: WEEK, status: 'pushed', parsed_workouts: PER_PACK, created_at: '2026-12-19T10:00:00Z' });
};
const RENAMED = [pack('g3', 'הצבים', 'SUB 2:45'), pack('g1', 'הארנבות', 'SUB 2:30'), pack('g2', 'השועלים', 'SUB 2:35')];
const c = () => db.client as never;

describe('not known is not "no plan"', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    seed([pack('g1', 'הארנבות'), pack('g2', 'השועלים')]);
  });

  it('a week written once for the whole club needs no lane', async () => {
    expect(await packWorkouts(c(), { workouts: [w(2, 'all')] }, 'g1')).toHaveLength(1);
    expect(await packWorkouts(c(), { group1: { workouts: [w(2, 'all')] } }, 'g1')).toHaveLength(1); // stored as group1 only
    expect(await packWorkouts(c(), null, 'g1')).toBeNull();
    expect(await packWorkouts(c(), {}, 'g1')).toBeNull();
  });
  it('a list that is stored and empty is this pack\'s empty week; one that is not stored is what the watch was sent', async () => {
    seed(RENAMED);
    expect(await packWorkouts(c(), { ...PER_PACK, group2: { workouts: [] } }, 'g2')).toEqual([]);
    const { group2: _missing, ...two } = PER_PACK;
    expect((await packWorkouts(c(), two, 'g2'))?.map((x) => x.workoutName)).toEqual(['one']);
  });
  it.each(['groups', 'athletes'])('%s not read: an error of its own', async (t) => {
    broken = t;
    await expect(loadPackLane(c(), 'g1')).rejects.toThrow('packs-not-read');
  });
});
