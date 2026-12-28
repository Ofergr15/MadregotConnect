// R75-01, step 1. A race that staff wrote for a trainee is a row of its own, holding the club's week with the race's day
// in it. The academy's screens read the coach's week, whichever of the two was written last, and never the club's days.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { dayCards, watchDates, watchKeys } from '@/lib/academy/day-cards';
import { createMemoryDb } from './helpers/memory-db';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { withTextMark } from '@/lib/garmin/watch-text';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/academy/settings-server', () => {
  const settings = async () => ({ tolerances: { distancePct: 0.1, durationPct: 0.1, paceSec: 5, hrBpm: 5 } });
  return { loadAcademySettings: settings, readAcademySettings: settings };
});
vi.mock('@/lib/pace-band/server', () => ({ paceBandTolerancesFor: async (_db: unknown, t: unknown) => () => t }));
vi.mock('@/lib/athletes/weekly-volume', () => ({ fetchWeeklyVolume: async () => ({ byAthlete: new Map() }) }));

const { computeAcademyWeekAdherence, computeAthleteWeekHistory } = await import('@/lib/academy/report');
const { loadPlanBasis } = await import('@/lib/academy/book-server');
const { plannedLoads } = await import('@/lib/academy/load-server');
const { loadGradedWeeks } = await import('@/lib/coach/graded-weeks-server');
const { readHub } = await import('@/lib/academy/hub-server');

const ME = '11111111-1111-4111-8111-111111111111'; // the plan reads ask for an own row only by a real id
const WEEK = '2026-12-13';
const NOW = new Date('2026-12-16T08:00:00Z');
const at = (dow: number) => `2026-12-${13 + dow}`;
const day = (dayOfWeek: number, name: string) => ({
  dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'pace', targetPaceMinPerKm: 300, targetPaceMaxPerKm: 300 }],
});
const row = (id: string, who: string | null, workouts: unknown[], o: Record<string, unknown> = {}, blob: Record<string, unknown> = {}) => ({
  id, coach_id: COACH_ID, athlete_id: who, week_start_date: WEEK, parsed_workouts: { workouts, ...blob }, status: 'pushed', created_at: '2026-12-10T00:00:00Z', original_input: null, ...o,
});
const CLUB = row('club', null, [day(1, 'מועדון'), day(3, 'מועדון'), day(5, 'מועדון')]);
/** A week planned day by day is 'partial', and a race is always saved as a draft. */
const own = (o: Record<string, unknown> = {}) => row('own', ME, [day(2, 'אישי')], { status: 'partial', ...o });
const race = (created_at: string, o: Record<string, unknown> = {}) =>
  row('race', ME, [day(1, 'מועדון'), day(3, 'מועדון'), day(5, 'מרוץ')], { status: 'draft', created_at, ...o }, { manual: true, personalDays: [5] });

const seed = (...rows: unknown[]) => { db.tables.weekly_plans.push(...(rows as Record<string, unknown>[])); };
const athlete = (o: Record<string, unknown> = {}) => db.tables.athletes.push({ id: ME, coach_id: COACH_ID, name: 'Noa', role: 'runner', is_academy: true, group_id: null, approved: true, status: 'active', created_at: '2026-01-01T00:00:00Z', ...o });

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {});
  db = createMemoryDb({ schema: {
    athletes: ['id', 'coach_id', 'name', 'avatar_url', 'role', 'extra_roles', 'is_academy', 'group_id', 'approved', 'status', 'created_at', 'approved_at', 'availability', 'academy_pause_reason', 'academy_capacity', 'academy_coach_id', 'garmin_auth'],
    groups: ['id', 'name', 'coach_id', 'pace_profile'],
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
    athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'moving_duration', 'average_pace', 'activity_type', 'source', 'laps', 'average_hr'],
    activity_plan_matches: ['id', 'athlete_id', 'weekly_plan_id', 'workout_key', 'activity_id'],
    academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
    academy_trainee_reports: ['athlete_id', 'workout_date', 'pain', 'created_at', 'read_at'],
    academy_workout_feedback: ['athlete_id', 'author_id', 'created_at', 'sent_at'],
  } });
});

describe.each([['the race first', '2026-12-09T00:00:00Z'], ['the academy week first', '2026-12-12T00:00:00Z']])('%s', (_, written) => {
  // As the database answers: the home reads the rows oldest first.
  const rows = () => [CLUB, own(), race(written)].sort((x, y) => String(x.created_at).localeCompare(String(y.created_at)));
  beforeEach(() => { athlete(); seed(...rows()); });

  it("the coach's board: graded by the coach's week", async () => {
    const { athletes } = await computeAcademyWeekAdherence({ weekStart: WEEK });
    expect(athletes[0].week.workouts.map((w) => w.date)).toEqual([at(2)]);
    expect((await computeAthleteWeekHistory({ athleteId: ME, fromWeek: WEEK, toWeek: WEEK }))[0]).toMatchObject({ plannedCount: 1 });
  });

  it("the staff's grid and kilometres: the same", async () => {
    const [runner] = await loadGradedWeeks(db.client, { weeks: [WEEK], runsTo: '2026-12-19', scope: null });
    expect(runner.weeks[0].adh.workouts.map((w) => w.date)).toEqual([at(2)]);
  });

  it("the home: the coach's workout, and it is on the watch by its own delivery", () => {
    const dates = [1, 2, 3, 4, 5].map(at);
    const planRows = rows().filter((r) => r.athlete_id === ME);
    const { cards } = dayCards({
      dates, athleteId: ME, groupId: null, planRows, packs: { refs: { 1: 230, 2: 250, 3: 270 }, versionOf: () => 2 }, tests: [], onWatch: new Set(), doneOn: () => false,
    });
    expect(Object.keys(cards)).toEqual([at(2)]);
    expect([...watchDates({ dates, athleteId: ME, planRows, deliveries: [{ workout_date: at(2), status: 'success', plan_id: 'own' }], weekStartOf: () => WEEK, today: at(1) })]).toEqual([at(2)]);
  });

  it('the planned load is of the coach\'s week and the race on its day (R80-01), never the club\'s days', async () => {
    expect(Object.keys((await plannedLoads(db.client, ME, [WEEK], 270)).byDate).sort()).toEqual([at(2), at(5)]);
  });

});

describe('a workout that changed after it was sent', () => {
  const { workouts } = normalizeParsedWorkouts({ workouts: [day(2, 'בוקר'), { ...day(2, 'ערב'), optional: true }] as never[] }) as unknown as { workouts: Array<{ workoutKey: string; steps: Array<{ durationValue: number }> }> };
  const sentAs = (i: number, paceTarget = true, date = at(2), plan_id = 'own') => ({
    workout_date: date, status: 'success', plan_id, workout_key: workouts[i].workoutKey,
    workout_data: { ...withTextMark(convertToGarminWorkout(workouts[i] as never, {}, { paceTarget, note: true })), garminAccountRef: 'x' },
  });
  const now = (change?: number) => [row('own', ME, workouts.map((w, i) => (i === change ? { ...w, steps: [{ ...w.steps[0], durationValue: 9000 }] } : w)))];
  const ask = (planRows: ReturnType<typeof now>, deliveries: ReturnType<typeof sentAs>[], today = at(1)) => ({
    dates: [...watchDates({ dates: [at(2)], athleteId: ME, planRows, deliveries, weekStartOf: () => WEEK, today })],
    keys: [...watchKeys({ athleteId: ME, planRows, deliveries, today })],
  });
  const key = (i: number) => `${at(2)}|${workouts[i].workoutKey}`;

  it('each of the day\'s workouts answers for itself', () => {
    const both = [sentAs(0), sentAs(1)];
    expect(ask(now(), both)).toEqual({ dates: [at(2)], keys: [key(0), key(1)] });
    expect(ask(now(0), both)).toEqual({ dates: [], keys: [key(1)] });
    expect(ask(now(1), both)).toEqual({ dates: [at(2)], keys: [key(0)] });
  });

  it('the pace alarms switched since are no correction; a day that has passed and an Apple Watch\'s row stay as they were', () => {
    expect(ask(now(), [sentAs(0, false)]).dates).toEqual([at(2)]);
    expect(ask(now(0), [sentAs(0)], at(3)).dates).toEqual([at(2)]);
    expect(ask(now(0), [{ ...sentAs(0), workout_data: { v: 1, hash: 'h' } as never }]).dates).toEqual([at(2)]);
  });
});

describe('a heart-rate workout sent before 24.12, when the watch did not show the heart rate', () => {
  const hr = (min: number, max: number) => ({ order: 1, type: 'interval', durationType: 'time', durationValue: 300, targetType: 'heart_rate', targetHrMinPct: min, targetHrMaxPct: max });
  const session = { dayOfWeek: 2, name: 'דופק', workoutName: 'שם מאושר', description: 'לא לרדוף', steps: [
    { ...hr(70, 75), type: 'warmup', notes: 'קל' }, { order: 2, type: 'interval', repeatCount: 4, repeatSteps: [hr(88, 93), { order: 2, type: 'recovery', durationType: 'time', durationValue: 90, targetType: 'no_target' }] },
  ] };
  // As the converter wrote it then (before 2eaeebaa8), written out.
  const NONE = { workoutTargetTypeId: 1, workoutTargetTypeKey: 'no.target' }, TIME = { conditionTypeId: 2, conditionTypeKey: 'time' };
  const step = (n: number, child: number | null, stepTypeId: number, stepTypeKey: string, sec: number, more = {}) => ({
    type: 'ExecutableStepDTO', stepId: n, stepOrder: n, childStepId: child, stepType: { stepTypeId, stepTypeKey }, endCondition: TIME, targetType: NONE, endConditionValue: sec, ...more,
  });
  const RUN = { sportTypeId: 1, sportTypeKey: 'running' };
  const OLD = { workoutName: 'דופק', description: 'Added by Madregot app', sportType: RUN, workoutSegments: [{ segmentOrder: 1, sportType: RUN, workoutSteps: [
    step(1, null, 1, 'warmup', 300, { description: 'קל' }),
    { type: 'RepeatGroupDTO', stepId: 2, stepOrder: 2, childStepId: null, stepType: { stepTypeId: 6, stepTypeKey: 'repeat' }, endCondition: { conditionTypeId: 7, conditionTypeKey: 'iterations' },
      numberOfIterations: 4, endConditionValue: 4, smartRepeat: false, targetType: NONE, workoutSteps: [step(3, 2, 3, 'interval', 300), step(4, 2, 4, 'recovery', 90)] },
  ] }] };
  const on = (workout: unknown, workout_data: unknown) => [...watchDates({
    dates: [at(2)], athleteId: ME, planRows: [row('own', ME, [workout])], weekStartOf: () => WEEK, today: at(1),
    deliveries: [{ workout_date: at(2), status: 'success', plan_id: 'own', workout_key: null, workout_data }],
  })].length === 1;

  it('is still on the watch, and one that was corrected since is not', () => {
    expect(on(session, OLD)).toBe(true);
    expect(on({ ...session, steps: [{ ...session.steps[0], durationValue: 600 }, session.steps[1]] }, OLD)).toBe(false);
  });

  it('a row that is marked was sent with the heart rate: a changed one is a correction', () => {
    const marked = withTextMark(convertToGarminWorkout(session as never, {}, { paceTarget: true, note: true }));
    expect(on(session, marked)).toBe(true);
    expect(on({ ...session, steps: [{ ...session.steps[0], targetHrMaxPct: 80 }, session.steps[1]] }, marked)).toBe(false);
  });
});

describe("the club's week by packs", () => {
  it("the trainee is graded by the version of their pack's goal, whatever the pack is called", async () => {
    db.tables.groups.push(...[['g1', 'Group 1', 'SUB 3:00'], ['g2', 'Group 3', 'SUB 2:40'], ['g3', 'Group 2', 'SUB 2:50']].map(([id, name, marathonGoal]) => ({ id, name, coach_id: COACH_ID, pace_profile: { marathonGoal } })));
    athlete({ group_id: 'g1' });
    const packs = Object.fromEntries([1, 2, 3].map((n) => [`group${n}`, { workouts: Array.from({ length: n }, (_, i) => day(i + 1, `pack ${n}`)) }]));
    seed({ ...CLUB, parsed_workouts: packs });
    const { athletes } = await computeAcademyWeekAdherence({ weekStart: WEEK });
    expect(athletes[0].week.workouts.map((w) => w.planned.name)).toEqual(['pack 3', 'pack 3', 'pack 3']);
    expect((await computeAthleteWeekHistory({ athleteId: ME, fromWeek: WEEK, toWeek: WEEK }))[0].plannedCount).toBe(3);
  });
});

describe('only a race', () => {
  beforeEach(() => { seed(CLUB, race('2026-12-12T00:00:00Z')); });

  it('a trainee in a club pack: graded and priced by the club\'s week, as any trainee their coach did not plan for', async () => {
    athlete({ group_id: 'g1' });
    const { athletes } = await computeAcademyWeekAdherence({ weekStart: WEEK });
    expect(athletes[0].week.workouts.map((w) => w.planned.name)).toEqual(['מועדון', 'מועדון', 'מועדון']);
    expect((await loadPlanBasis(db.client, ME, WEEK, 280)).fromClub).toBe(true);
  });

  it('the coach is still reminded to plan the week', async () => {
    athlete();
    db.tables.weekly_plans.push(race('2026-12-12T00:00:00Z', { id: 'next', week_start_date: '2026-12-20' }));
    const h = await readHub({ view: 'coach', views: ['coach'], callerId: 'coach', scope: null, now: NOW });
    expect(h.trainees[0].hasNextPlan).toBe(false);
    db.tables.weekly_plans.push(own({ id: 'n2', week_start_date: '2026-12-20' }));
    expect((await readHub({ view: 'coach', views: ['coach'], callerId: 'coach', scope: null, now: NOW })).trainees[0].hasNextPlan).toBe(true);
  });

  it('a club runner outside the academy: the week with the race in it is theirs, as before', async () => {
    athlete({ is_academy: false, group_id: 'g1' });
    const [runner] = await loadGradedWeeks(db.client, { weeks: [WEEK], runsTo: '2026-12-19', scope: null });
    expect(runner.weeks[0].adh.workouts.map((w) => w.planned.name)).toEqual(['מועדון', 'מועדון', 'מרוץ']);
  });
});
