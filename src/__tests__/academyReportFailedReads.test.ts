import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb, uid } from './helpers/memory-db';
import { failingReads, filtersBy, TIMEOUT, type ReadCall } from './helpers/failing-reads';

/**
 * The week report behind the coach's board, the members list, the trainee's week and the weekly mail: a read that
 * failed throws. It used to answer "nobody ran", the club's week instead of the trainee's own, or an empty academy.
 */

let db: ReturnType<typeof createMemoryDb>;
let fails: (table: string, calls: ReadCall[]) => boolean;
// Every week here follows the no-club-week rule (lib/plans/club-week-from.ts).
vi.mock('@/lib/plans/club-week-from', () => ({ CLUB_WEEK_RULE_FROM: '2000-01-02' }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => failingReads(db.client, (t, c) => fails(t, c)) }));
vi.mock('@/lib/academy/settings-server', () => ({
  loadAcademySettings: async () => ({ tolerances: { distancePct: 0.1, durationPct: 0.1, paceSec: 5, hrBpm: 5 } }),
}));
vi.mock('@/lib/pace-band/server', () => ({ paceBandTolerancesFor: async (_db: unknown, t: unknown) => () => t }));

const { computeAcademyWeekAdherence, computeAthleteWeekHistory } = await import('@/lib/academy/report');
const { PacksNotRead } = await import('@/lib/plans/pack-key');

const WEEK = '2026-12-13';
const T = uid();
const day = (dayOfWeek: number) => ({
  dayOfWeek, name: 'ריצה', steps: [{ order: 1, type: 'run', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }],
});
const PLAN = ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'];

beforeEach(() => {
  fails = () => false;
  // One answer holds 1,000 rows, as in production.
  db = createMemoryDb({ maxRows: 1000, schema: {
    athletes: ['id', 'coach_id', 'name', 'is_academy', 'group_id', 'approved', 'status'],
    groups: ['id', 'name', 'coach_id', 'pace_profile'],
    weekly_plans: PLAN,
    athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'moving_duration', 'average_pace', 'activity_type', 'source', 'laps', 'average_hr'],
    activity_plan_matches: ['athlete_id', 'weekly_plan_id', 'workout_key', 'activity_id', 'match_method'],
  } });
  db.tables.athletes.push({ id: T, coach_id: COACH_ID, name: 'Noa', is_academy: true, group_id: null, approved: true, status: 'active' });
  // The club's week has three sessions, the trainee's own has one, and it was run.
  db.tables.weekly_plans.push(
    { id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, parsed_workouts: { workouts: [day(1), day(3), day(5)] }, status: 'pushed', created_at: '2026-12-12T09:00:00Z' },
    { id: uid(), coach_id: COACH_ID, athlete_id: T, week_start_date: WEEK, parsed_workouts: { workouts: [day(2)] }, status: 'pushed', created_at: '2026-12-12T10:00:00Z' },
  );
  db.tables.athlete_activities.push({
    id: uid(), athlete_id: T, start_time: '2026-12-15T06:00:00+00:00', distance: 8000, duration: 2700, moving_duration: 2700, average_pace: 337, activity_type: 'running', source: null, laps: null, average_hr: null,
  });
});

const week = () => computeAcademyWeekAdherence({ weekStart: WEEK });
const history = () => computeAthleteWeekHistory({ athleteId: T, fromWeek: WEEK, toWeek: WEEK });
const personal = (t: string, c: ReadCall[]) => t === 'weekly_plans' && (filtersBy(c, 'in', 'athlete_id') || filtersBy(c, 'eq', 'athlete_id'));

describe('one week of the academy', () => {
  it('everything read: the trainee is graded on their own week, and the run counts', async () => {
    const { athletes } = await week();
    expect(athletes.map((a) => [a.week.plannedCount, a.week.completedCount])).toEqual([[1, 1]]);
  });

  it.each([
    ['the roster', (t: string) => t === 'athletes'],
    ['the personal weeks', personal],
    ['the runs', (t: string) => t === 'athlete_activities'],
  ])('%s not read: it throws', async (_what, pick) => {
    fails = pick;
    await expect(week()).rejects.toEqual(TIMEOUT);
  });
});

describe('more rows than one answer holds', () => {
  const B = uid();
  const run = (id: string, athlete: string, date: string) => ({
    id, athlete_id: athlete, start_time: `${date}T06:00:00+00:00`, distance: 8000, duration: 2700, moving_duration: 2700, average_pace: 337, activity_type: 'running', source: null, laps: null, average_hr: null,
  });
  beforeEach(() => {
    db.tables.athletes.push({ id: B, coach_id: COACH_ID, name: 'Adi', is_academy: true, group_id: null, approved: true, status: 'active' });
    db.tables.weekly_plans.push({ id: 'plan-b', coach_id: COACH_ID, athlete_id: B, week_start_date: WEEK, parsed_workouts: { workouts: [day(2)] }, status: 'pushed', created_at: '2026-12-12T10:00:00Z' });
  });
  const weekOfB = async () => (await week()).athletes.find((a) => a.athleteId === B)!.week;

  it('the runs: whoever comes after row 1,000 ran too', async () => {
    db.tables.athlete_activities.push(...Array.from({ length: 1000 }, (_, i) => run(`a${String(i).padStart(4, '0')}`, T, '2026-12-15')), run('zz', B, '2026-12-15'));
    expect((await weekOfB()).completedCount).toBe(1);
  });

  it('the matches: a run on another day still closes the session it was matched to', async () => {
    db.tables.athlete_activities.push(run('zz', B, '2026-12-16'));
    db.tables.activity_plan_matches.push(
      ...Array.from({ length: 1000 }, (_, i) => ({ id: `a${String(i).padStart(4, '0')}`, athlete_id: B, weekly_plan_id: 'plan-b', workout_key: `other${i}`, activity_id: `gone${i}` })),
    );
    const before = await weekOfB();
    expect(before.completedCount).toBe(0);
    db.tables.activity_plan_matches.push({ id: 'zz', athlete_id: B, weekly_plan_id: 'plan-b', workout_key: before.workouts[0].planned.workoutKey, activity_id: 'zz' });
    expect((await weekOfB()).completedCount).toBe(1);
  });
});

describe('many weeks of one trainee', () => {
  it('everything read: the week as it was', async () => {
    expect((await history()).map((w) => [w.plannedCount, w.completedCount, w.ranM])).toEqual([[1, 1, 8000]]);
  });

  it.each([
    ['the personal weeks', personal],
    ['the club weeks', (t: string, c: ReadCall[]) => t === 'weekly_plans' && filtersBy(c, 'is', 'athlete_id')],
    ['the runs', (t: string) => t === 'athlete_activities'],
  ])('%s not read: it throws', async (_what, pick) => {
    fails = pick;
    await expect(history()).rejects.toEqual(TIMEOUT);
  });
});

describe('a club week with a version for each pack', () => {
  const groups = (t: string) => t === 'groups';
  const packHistory = (t: string) => t === 'athlete_pack_history';
  beforeEach(() => {
    // The packs are numbered by their goals, not by the order of the rows.
    db.tables.groups.push(...[['g3', '2:45'], ['g1', '2:30'], ['g2', '2:35']].map(([id, goal]) => ({ id, coach_id: COACH_ID, name: `SUB ${goal}`, pace_profile: { marathonGoal: `SUB ${goal}` } })));
    db.tables.athletes[0].group_id = 'g3';
    db.tables.weekly_plans[0].parsed_workouts = { group1: { workouts: [day(1)] }, group2: { workouts: [day(1), day(3)] }, group3: { workouts: [day(1), day(3), day(5)] } };
    db.tables.weekly_plans.splice(1, 1); // no week of their own
  });

  it('everything read: the version of their pack', async () => {
    expect((await week()).athletes[0].week.plannedCount).toBe(3);
    expect((await history())[0].plannedCount).toBe(3);
  });

  it.each([['the packs', groups], ['the pack history', packHistory]])('%s not read: it throws, never the middle pack\'s version', async (_what, pick) => {
    fails = pick;
    await expect(week()).rejects.toBeInstanceOf(PacksNotRead);
    await expect(history()).rejects.toBeInstanceOf(PacksNotRead);
  });

  it('the trainee\'s own row not read: their many weeks throw the same', async () => {
    fails = (t, c) => t === 'athletes' && filtersBy(c, 'eq', 'id');
    await expect(history()).rejects.toBeInstanceOf(PacksNotRead);
  });

  it('no pack today and the pack history not read: it throws, never "no plan"', async () => {
    db.tables.athletes[0].group_id = null;
    db.tables.weekly_plans[0].parsed_workouts = { workouts: [day(1), day(3)] };
    expect((await week()).athletes[0].week.plannedCount).toBe(0); // read, and in no pack: the club's week is not theirs
    fails = packHistory;
    await expect(week()).rejects.toBeInstanceOf(PacksNotRead);
    await expect(history()).rejects.toBeInstanceOf(PacksNotRead);
  });

  it('a week of their own needs no pack, and one written for everybody needs only whose it is: they are graded', async () => {
    fails = groups;
    db.tables.weekly_plans[0].parsed_workouts = { workouts: [day(1), day(3)] };
    expect((await week()).athletes[0].week.plannedCount).toBe(2);
    fails = (t) => groups(t) || packHistory(t);
    db.tables.weekly_plans[0].parsed_workouts = { group1: { workouts: [day(1)] } };
    db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: T, week_start_date: WEEK, parsed_workouts: { workouts: [day(2)] }, status: 'pushed', created_at: '2026-12-12T10:00:00Z' });
    expect((await week()).athletes[0].week.plannedCount).toBe(1);
    expect((await history())[0].plannedCount).toBe(1);
  });
});
