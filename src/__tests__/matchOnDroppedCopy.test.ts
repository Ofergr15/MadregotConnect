import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { keptCopies, matchesOfKept } from '@/lib/academy/twins';
import { COACH_ID } from '@/lib/constants';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * A run saved twice (the watch's recording and its Strava copy), and the plan match is on the copy. The screens drop the copy,
 * so its match has to count for the recording they keep: a workout done on another day has no other way to be found.
 */
vi.hoisted(() => { process.env.TZ = 'UTC'; });
vi.setConfig({ testTimeout: 60_000 });
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const PACK = uid(), PLAN = uid(), RUNNERS = [uid(), uid(), uid(), uid()], ME = RUNNERS[0], WEEK = '2026-12-20', TUE = '2026-12-22', WED = '2026-12-23';
const COPY = uid(), WATCH = uid(), EARLY = uid();
const work = (dayOfWeek: number, km: number, name = 'ריצה') => ({
  dayOfWeek, name, description: '', distanceMinKm: km, expectedDistanceM: km * 1000,
  steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: km * 1000, targetType: 'no_target' }],
});
const plan = (...workouts: object[]) => db.tables.weekly_plans.push({
  id: PLAN, coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-19T10:00:00Z', parsed_workouts: normalizeParsedWorkouts({ workouts }),
});
const run = (id: string, at: string, km: number, source = 'garmin') => db.tables.athlete_activities.push({
  id, athlete_id: ME, start_time: `${at}:00Z`, distance: km * 1000, duration: km * 300, moving_duration: km * 300, average_pace: 300, activity_type: 'running', source, garmin_activity_id: db.tables.athlete_activities.length + 1,
});
const keyOf = (i: number) => (db.tables.weekly_plans[0].parsed_workouts as { workouts: Array<{ workoutKey: string }> }).workouts[i].workoutKey;
const tie = (activity_id: string, workout_key: string) => db.tables.activity_plan_matches.push({ id: uid(), activity_id, athlete_id: ME, weekly_plan_id: PLAN, workout_key, group_number: 1, match_method: 'auto', score: 90 });

type Done = Array<[date: string, run: string | null]>;
const rows = (w: Array<{ date: string; completed: boolean; actual?: { id: string } | null }>): Done => w.map((x) => [x.date, x.completed ? x.actual!.id : null]);
const grid = async () => rows((await (await import('@/lib/coach/graded-weeks-server')).loadGradedWeeks(db.client, { weeks: [WEEK], runsTo: '2026-12-24', scope: new Set([ME]) }))[0].weeks[0].adh.workouts);
const roster = async () => (await (await import('@/lib/coach/roster-server')).computeRoster(db.client, { onlyAthleteId: ME })).runners[0].accuracy.at(-1)!.done;
const report = async (other?: { date: string; workoutKey: string }) => (await (await import('@/lib/academy/report')).computeAcademyWeekAdherence({ weekStart: WEEK, onlyAthleteId: ME, other })).athletes[0];
const history = async () => (await (await import('@/lib/academy/report')).computeAthleteWeekHistory({ athleteId: ME, fromWeek: WEEK, toWeek: WEEK }))[0];
const pack = async () => (await (await import('@/lib/club/pack-week')).loadPackWeekAggregate(db.client, PACK, { drafts: true }))!;
/** The club summary's % of this week, for the one pack. */
const club = async () => (await (await import('@/lib/club/summary')).loadClubSummary(db.client, { isStaff: true } as never)).adherence.byPack[0].pct.at(-1);
const table = async () => {
  const { computeWorkoutsTable } = await import('@/lib/coach/workouts-table');
  return (await computeWorkoutsTable(db.client, { from: WEEK, to: '2026-12-24', groupId: null, sort: 'date', dir: 'desc', page: 1, pageSize: 50 } as never, { scope: null, viewerId: null })).rows.map((r) => [r.activityId, r.planPct]);
};

beforeAll(async () => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T09:00:00+02:00') }); await import('@/lib/coach/roster-server'); await import('@/lib/coach/workouts-table'); }, 120_000);
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
  db = createMemoryDb({ schema: SCHEMA });
  db.tables.groups.push({ id: PACK, name: 'Group 1', coach_id: COACH_ID });
  for (const id of RUNNERS) db.tables.athletes.push({ id, coach_id: COACH_ID, name: 'R', group_id: PACK, status: 'active', approved: true, is_academy: true, created_at: '2025-01-01T00:00:00Z' });
  db.tables.feature_enablements.push({ feature: 'athlete_moved_workout_in_packs', scope_type: 'club', scope_id: '*', enabled: true, set_at: '2026-12-01T00:00:00Z' });
});

describe("Tuesday's workout done on Wednesday, and the matcher took the Strava copy", () => {
  beforeEach(async () => {
    plan(work(2, 10));
    run(COPY, `${WED}T06:00`, 10, 'strava');
    run(WATCH, `${WED}T06:01`, 10);
    await (await import('@/lib/plans/match-athlete-activities')).matchAthleteActivities(db.client, ME);
    expect(db.tables.activity_plan_matches.map((m) => m.activity_id)).toEqual([COPY]);
  });

  it('it is done, by the recording that is kept, on every screen', async () => {
    const saved = JSON.stringify([db.tables.activity_plan_matches, db.tables.athlete_activities]);
    expect(await grid()).toEqual([[TUE, WATCH]]);
    expect(await roster()).toBe(1);
    expect(rows((await report()).week.workouts)).toEqual([[TUE, WATCH]]);
    expect(await history()).toMatchObject({ completedCount: 1, ranM: 10_000 });
    expect(await pack()).toMatchObject({ sessionsDone: 1, kmDone: 10 });
    expect(await club()).toBe(25);
    expect(await table()).toEqual([[WATCH, 100]]);
    expect(JSON.stringify([db.tables.activity_plan_matches, db.tables.athlete_activities])).toBe(saved);
  });
});

describe('one run is not two workouts', () => {
  it('each recording was matched to another workout: the match of the kept one stands', async () => {
    plan(work(2, 10), work(3, 10));
    run(COPY, `${WED}T06:00`, 10, 'strava');
    run(WATCH, `${WED}T06:01`, 10);
    tie(COPY, keyOf(0)); tie(WATCH, keyOf(1));
    expect(await grid()).toEqual([[TUE, null], [WED, WATCH]]);
    expect(await roster()).toBe(1);
    expect(rows((await report()).week.workouts)).toEqual([[TUE, null], [WED, WATCH]]);
    expect(await history()).toMatchObject({ completedCount: 1 });
    expect(await pack()).toMatchObject({ sessionsDone: 1, sessionsPlanned: 8 });
    expect(await club()).toBe(13); // 1 of 8, not 2
  });
});

describe('two workouts on one day, two runs, the second one saved twice', () => {
  it('each workout has its own run', async () => {
    plan(work(2, 10, 'בוקר'), work(2, 8, 'ערב'));
    expect(keyOf(0)).not.toBe(keyOf(1));
    run(EARLY, `${TUE}T06:00`, 8.5);
    run(COPY, `${TUE}T18:00`, 9.5, 'strava');
    run(WATCH, `${TUE}T18:01`, 9.5);
    // By distance alone the evening run is nearer to the morning's 10 km.
    tie(EARLY, keyOf(0)); tie(COPY, keyOf(1));
    expect(await grid()).toEqual([[TUE, EARLY]]);
    const both = await report({ date: TUE, workoutKey: keyOf(1) });
    expect(rows(both.week.workouts)).toEqual([[TUE, EARLY]]);
    expect(both.other).toMatchObject({ completed: true, actual: { id: WATCH } });
  });
  it('the morning was matched to the copy: the morning keeps that run, not the nearer-looking one', async () => {
    plan(work(2, 10, 'בוקר'), work(2, 8, 'ערב'));
    run(COPY, `${TUE}T06:00`, 8.5, 'strava');
    run(WATCH, `${TUE}T06:01`, 8.5);
    run(EARLY, `${TUE}T18:00`, 9.5);
    tie(COPY, keyOf(0)); tie(EARLY, keyOf(1));
    expect(await grid()).toEqual([[TUE, WATCH]]);
    expect(rows((await report()).week.workouts)).toEqual([[TUE, WATCH]]);
    expect(await roster()).toBe(1);
  });
});

describe('the rule itself', () => {
  const rec = (id: string, clock: string, source: string) => ({ id, athlete_id: 'a', start_time: `${TUE}T${clock}:00Z`, distance: 10_000, duration: 3000, source });
  it('three recordings of one run: every dropped one leads to the one that stays', () => {
    expect([...keptCopies([rec('s', '06:00', 'strava'), rec('m', '06:01', 'manual'), rec('g', '06:02', 'garmin')])]).toEqual([['s', 'g'], ['m', 'g']]);
  });
  it('nothing dropped, nothing changed', () => {
    const byKey = new Map([['k', ['x']]]);
    expect(matchesOfKept(byKey, new Map([['other', 'y']]))).toBe(byKey);
  });
  it('staff said the kept one is not of the plan: the copy does not bring it back', () => {
    const byKey = new Map([['none:g', ['g']], ['k', ['s']]]);
    expect(matchesOfKept(byKey, new Map([['s', 'g']])).get('k')).toEqual(['s']);
  });
});
