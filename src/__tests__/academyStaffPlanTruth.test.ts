import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { referenceFromGoal } from '@/lib/academy/senior-pick';

/** What counts as a trainee's plan on the staff's screens and in the weekly mail: only what the trainee was given. */

const WEEK = '2026-12-13';
const SCHEMA = {
  athletes: ['id', 'coach_id', 'name', 'status', 'approved', 'group_id', 'is_academy', 'is_youth', 'academy_joined_on'],
  groups: ['id', 'coach_id', 'name', 'pace_profile'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'moving_duration', 'average_pace', 'average_hr', 'laps', 'activity_type', 'source'],
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
  weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'source'],
  workout_deliveries: ['plan_id'],
  activity_plan_matches: ['athlete_id', 'weekly_plan_id', 'workout_key', 'activity_id'],
  app_settings: ['key', 'value'],
};
let db = createMemoryDb({ schema: SCHEMA });
let versionsDown = false;
const client = () => ({
  from: (t: string) => { if (t === 'weekly_plan_versions' && versionsDown) throw new Error('down'); return db.client.from(t); },
  storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) },
});
// Every week here follows the no-club-week rule (lib/plans/club-week-from.ts).
vi.mock('@/lib/plans/club-week-from', () => ({ CLUB_WEEK_RULE_FROM: '2000-01-02' }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => client() }));
const { computeAcademyWeekAdherence, computeAthleteWeekHistory } = await import('@/lib/academy/report');
const { loadEvidence } = await import('@/lib/academy/coach-tools-server');
const { loadPlanBasis } = await import('@/lib/academy/book-server');

const days = (...d: number[]) => ({ workouts: d.map((dayOfWeek) => ({ dayOfWeek, name: 'Easy', distanceMinKm: 10, distanceMaxKm: 10, steps: [{ type: 'active', durationType: 'distance', durationValue: 10000 }] })) });
const person = (id: string, o = {}) => db.tables.athletes.push({ id, coach_id: COACH_ID, name: id, status: 'active', approved: true, group_id: null, is_academy: true, is_youth: false, academy_joined_on: '2026-02-01', ...o });
const plan = (id: string, athlete_id: string | null, status: string, ...d: number[]) =>
  db.tables.weekly_plans.push({ id, coach_id: COACH_ID, athlete_id, week_start_date: WEEK, status, parsed_workouts: days(...d), created_at: '2026-12-10T00:00:00Z' });
const takenBack = (plan_id: string, athlete_id: string | null) => db.tables.weekly_plan_versions.push({
  id: `v-${plan_id}`, plan_id, athlete_id, state: 'unpublished', week_start: WEEK, published_at: '2026-12-10T00:00:00Z', source: { takenBackAt: '2026-12-12T00:00:00Z' },
});
/** Each trainee's planned days, and 'none' for "no plan". */
const planned = async (o = {}) => Object.fromEntries((await computeAcademyWeekAdherence({ weekStart: WEEK, ...o })).athletes
  .map((a) => [a.athleteId, a.noPlan ? 'none' : a.week.workouts.map((w) => Number(w.date.slice(8)) - 13)]));

beforeEach(() => {
  db = createMemoryDb({ schema: SCHEMA });
  versionsDown = false;
  db.tables.groups.push(...[['g1', 'SUB 2:30'], ['g2', 'SUB 2:35'], ['g3', 'SUB 2:45']].map(([id, marathonGoal]) => ({ id, coach_id: COACH_ID, name: id, pace_profile: { marathonGoal } })));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('D-04: a week the coach took back', () => {
  it('is no plan for a trainee of the academy only, so none of its days is missed', async () => {
    person('t'); person('u');
    plan('p', 't', 'draft', 0, 2); takenBack('p', 't');
    plan('q', 'u', 'pushed', 0, 2);
    expect(await planned()).toEqual({ t: 'none', u: [0, 2] });
    expect(await planned({ onlyAthleteId: 't' })).toEqual({ t: 'none' });
    expect(await computeAthleteWeekHistory({ athleteId: 't', fromWeek: WEEK, toWeek: WEEK })).toMatchObject([{ plannedCount: 0 }]);
  });

  it('leaves the club week in place for a trainee who has a pack, and that is not their own evidence', async () => {
    person('t', { group_id: 'g1' });
    plan('club', null, 'pushed', 1);
    plan('p', 't', 'draft', 0, 2); takenBack('p', 't');
    expect(await planned()).toEqual({ t: [1] });
    expect(await computeAthleteWeekHistory({ athleteId: 't', fromWeek: WEEK, toWeek: WEEK })).toMatchObject([{ plannedCount: 1 }]);
    expect((await loadEvidence(client() as never, ['t'], {}, '2026-12-18')).t.weeks).toEqual([]);
  });

  it('the club week taken back is nobody\'s plan', async () => {
    person('t', { group_id: 'g1' });
    plan('club', null, 'draft', 1); takenBack('club', null);
    expect(await planned()).toEqual({ t: [] });
  });

  it('a week that was sent and is being edited still counts', async () => {
    person('t');
    plan('p', 't', 'draft', 0, 2);
    db.tables.workout_deliveries.push({ plan_id: 'p' });
    expect(await planned()).toEqual({ t: [0, 2] });
    expect((await loadEvidence(client() as never, ['t'], {}, '2026-12-18')).t.weeks).toHaveLength(1);
  });

  it('not known whether it was taken back: an error, not "missed" and not "no plan"', async () => {
    person('t');
    plan('p', 't', 'draft', 0, 2);
    versionsDown = true;
    await expect(planned()).rejects.toMatchObject({ name: 'PlanNotRead' });
  });

  it('a race beside a week that could not be read does not stand in for it', async () => {
    person('t', { group_id: 'g1' });
    plan('club', null, 'pushed', 1);
    plan('p', 't', 'draft', 0, 2);
    db.tables.weekly_plans.push({ id: 'race', coach_id: COACH_ID, athlete_id: 't', week_start_date: WEEK, status: 'draft', parsed_workouts: { manual: true, ...days(5) }, created_at: '2026-12-11T00:00:00Z' });
    versionsDown = true;
    await expect(planned()).rejects.toMatchObject({ name: 'PlanNotRead' });
    await expect(loadPlanBasis(client() as never, 't', WEEK, 270)).rejects.toMatchObject({ name: 'PlanNotRead' });
  });
});

describe('whose paces the week is in, as the report graded it (loadPlanBasis)', () => {
  const basis = () => loadPlanBasis(client() as never, 't', WEEK, 270);
  const ref = (min: number) => referenceFromGoal(2 * 3600 + min * 60);
  const club = (id: string, status: string, created: string) => db.tables.weekly_plans.push({ id, coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status, created_at: created,
    parsed_workouts: { group1: days(1), group2: days(1), group3: days(1) } });

  it("own week taken back: the club's, restated from the pack's paces; sent again: their own", async () => {
    person('t', { group_id: 'g3' });
    club('club', 'pushed', '2026-12-10T00:00:00Z');
    plan('p', 't', 'draft', 0, 2); takenBack('p', 't');
    expect(await basis()).toEqual({ fromClub: true, referenceSec: ref(45), drawAtSec: 270, scale: 270 / ref(45) });
    db.tables.weekly_plans.find((p) => p.id === 'p')!.status = 'pushed';
    expect(await basis()).toMatchObject({ fromClub: false, scale: 1 });
  });

  it('a week that was sent and is being edited is their own', async () => {
    person('t', { group_id: 'g3' });
    club('club', 'pushed', '2026-12-10T00:00:00Z');
    plan('p', 't', 'draft', 0, 2);
    db.tables.workout_deliveries.push({ plan_id: 'p' });
    expect(await basis()).toMatchObject({ fromClub: false });
  });

  it("the club's newer draft is not the one read: its list would be pack 1's paces", async () => {
    person('t', { group_id: 'g3' });
    club('club', 'pushed', '2026-12-10T00:00:00Z');
    plan('new', null, 'draft', 1);
    db.tables.weekly_plans.at(-1)!.created_at = '2026-12-12T00:00:00Z';
    expect(await basis()).toMatchObject({ fromClub: true, referenceSec: ref(45) });
  });
});

describe('A-03: a trainee who joined in the middle of the week', () => {
  it('has missed nothing from the days before, in a list; their own board still has those days', async () => {
    person('new', { academy_joined_on: '2026-12-16' });
    person('old', { academy_joined_on: null });
    for (const who of ['new', 'old']) plan(`p-${who}`, who, 'pushed', 0, 1, 3, 5);
    expect(await planned()).toEqual({ new: [3, 5], old: [0, 1, 3, 5] });
    expect(await planned({ onlyAthleteIds: ['new'] })).toEqual({ new: [3, 5] });
    expect(await planned({ onlyAthleteId: 'new' })).toEqual({ new: [0, 1, 3, 5] });
  });

  it('before the column is there everybody is counted as before, and somebody not let in yet is not', async () => {
    db = createMemoryDb({ schema: { ...SCHEMA, athletes: SCHEMA.athletes.filter((c) => c !== 'academy_joined_on') } });
    for (const [id, approved] of [['new', true], ['waiting', false]]) db.tables.athletes.push({ id, coach_id: COACH_ID, name: id, status: 'active', approved, group_id: null, is_academy: true, is_youth: false });
    plan('p', 'new', 'pushed', 0, 3);
    expect(await planned()).toEqual({ new: [0, 3] });
  });
});
