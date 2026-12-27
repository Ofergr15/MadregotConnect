import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { COPY_MATCH_FROM } from '@/lib/plan-execution/run-match';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * A run saved twice, and its plan match is on the Strava copy. The grids count that match for the watch's recording
 * (matchOnDroppedCopy); the feed card and the opened run say the same, for runs from COPY_MATCH_FROM on.
 */
vi.hoisted(() => { process.env.TZ = 'UTC'; });
vi.setConfig({ testTimeout: 60_000 });
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
/** The read of the copies' own matches fails. */
let copiesDown = false;
const who = vi.hoisted(() => ({ self: true }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: who.self ? ME : 'mate', isStaff: false, isSuperUser: false, role: 'runner', roles: [] } }),
  mayActFor: () => who.self,
}));

const ME = uid(), GROUP = uid(), COPY = uid(), WATCH = uid();
const step = (m: number, pace: number) => ({ order: 1, type: 'active', durationType: 'distance', durationValue: m, targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace + 10 });
const work = (dayOfWeek: number, km: number, pace: number) => ({ dayOfWeek, name: `ריצה ${km}`, description: '', distanceMinKm: km, expectedDistanceM: km * 1000, steps: [step(km * 1000, pace)] });
const run = (id: string, at: string, source: string, km = 10): Record<string, unknown> => ({
  id, athlete_id: ME, start_time: `${at}:00Z`, distance: km * 1000, duration: km * 300, moving_duration: km * 300, average_pace: 300, activity_type: 'running', source, garmin_activity_id: Number(at.replace(/\D/g, '')),
  laps: Array.from({ length: km }, () => ({ distance: 1000, duration: 300, averagePace: 300 })),
});
/** Tuesday: 10 km at 5:00. Wednesday: an easy 6 km at 6:00. Tuesday's was run on Wednesday, and the matcher took the copy. */
const setUp = async (week: string, wed: string) => {
  db.tables.weekly_plans.push({
    id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: week, status: 'pushed', created_at: `${week}T00:00:00Z`,
    parsed_workouts: normalizeParsedWorkouts({ workouts: [work(2, 10, 295), work(3, 6, 360)] }),
  });
  db.tables.athlete_activities.push(run(COPY, `${wed}T06:00`, 'strava'), run(WATCH, `${wed}T06:01`, 'garmin'));
  await (await import('@/lib/plans/match-athlete-activities')).matchAthleteActivities(db.client, ME);
  expect(db.tables.activity_plan_matches.map((m) => m.activity_id)).toEqual([COPY]);
};
const TOL = async () => (await import('@/lib/academy/adherence')).DEFAULT_TOLERANCES;
const feed = async (rows = db.tables.athlete_activities.filter((r) => r.id === WATCH)) => (await import('@/lib/feed/plan-verdicts')).loadFeedPlanVerdicts(db.client, rows as never, { athleteId: ME, isStaff: false });
const page = async (q = 'verdict=1&bands=1') => (await (await import('@/app/api/academy/segments/route')).GET(new Request(`http://x/api/academy/segments?${q}&activityId=${WATCH}`, { headers: { authorization: 'Bearer x' } }))).json();
const opened = async () => (await import('@/lib/plan-execution/resolve')).resolveExecutionVerdict(db.client, WATCH, await TOL());
const summary = async () => (await (await import('@/lib/plan-execution/resolve')).resolveExecutionSummaries(db.client, [WATCH], await TOL()))[0];
const grid = async (week: string) => (await (await import('@/lib/academy/report')).computeAcademyWeekAdherence({ weekStart: week, onlyAthleteId: ME, withExecution: true })).athletes[0].week.workouts[0];

const WEEK = '2026-12-27', WED = '2026-12-30';
beforeAll(async () => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T09:00:00+02:00') }); await import('@/app/api/academy/segments/route'); }, 120_000);
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
  who.self = true;
  copiesDown = false;
  db = createMemoryDb({ schema: SCHEMA, fail: (q) => (copiesDown && q.op === 'select' && q.table === 'activity_plan_matches' && q.filters.some((f) => f === `activity_id=in.(${COPY})`) ? { code: '57014', message: 'timeout' } : null) });
  db.tables.groups.push({ id: GROUP, name: 'Group 1', coach_id: COACH_ID });
  db.tables.athletes.push({ id: ME, coach_id: COACH_ID, name: 'R', group_id: GROUP, status: 'active', approved: true, is_academy: true, created_at: '2025-01-01T00:00:00Z' });
});

describe('one run, one grade', () => {
  beforeEach(() => setUp(WEEK, WED));

  it("the grid, the feed card, the run's page and the opened run grade it by Tuesday's workout", async () => {
    const saved = JSON.stringify(db.tables.activity_plan_matches);
    const g = await grid(WEEK);
    expect(g).toMatchObject({ date: '2026-12-29', completed: true, actual: { id: WATCH }, execution: { score: 100 } });
    const card = (await feed()).get(WATCH);
    expect(card).toMatchObject({ status: 'graded', score: 100, plannedKm: 10 });
    const p = await page();
    expect(p).toMatchObject({ workoutName: 'ריצה 10', verdict: { status: 'graded', score: 100 } });
    expect(await opened()).toMatchObject({ status: 'graded', score: 100, workoutName: 'ריצה 10' });
    expect(await summary()).toMatchObject({ status: 'graded', score: 100 });
    // The coach's step by step (no verdict asked) answers about the same workout.
    expect(await page('')).toMatchObject({ activityId: WATCH, segments: [{ plannedPaceMin: 295 }] });
    expect(JSON.stringify(db.tables.activity_plan_matches)).toBe(saved);
  });

  it('a match of its own stands', async () => {
    const own = db.tables.activity_plan_matches[0];
    db.tables.activity_plan_matches.push({ ...own, id: uid(), activity_id: WATCH, workout_key: String(own.workout_key).replace('day-2', 'day-3') });
    expect(await page()).toMatchObject({ workoutName: 'ריצה 6' });
    expect(await opened()).toMatchObject({ workoutName: 'ריצה 6' });
    expect((await feed()).get(WATCH)).toMatchObject({ plannedKm: 6 });
  });

  it("the copies' matches are not read: the answer of before, and no error", async () => {
    copiesDown = true;
    expect(await page()).toMatchObject({ workoutName: 'ריצה 6' });
    expect((await feed()).get(WATCH)).toMatchObject({ plannedKm: 6 });
    expect(await summary()).toMatchObject({ status: 'unplanned' });
  });

  it('a teammate still gets no grade', async () => {
    who.self = false;
    expect((await page()).verdict).toBeNull();
    expect((await (await import('@/lib/feed/plan-verdicts')).loadFeedPlanVerdicts(db.client, db.tables.athlete_activities as never, { athleteId: 'mate', isStaff: false })).size).toBe(0);
  });

  it('a page of cards costs the reads of one card', async () => {
    const reads = async (rows: Array<Record<string, unknown>>) => {
      const from = db.client.from.bind(db.client);
      const seen: string[] = [];
      db.client.from = ((t: string) => { seen.push(t); return from(t); }) as typeof from;
      await feed(rows as never);
      db.client.from = from;
      return seen.filter((t) => t === 'athlete_activities' || t === 'activity_plan_matches').length;
    };
    const watch = db.tables.athlete_activities.filter((r) => r.id === WATCH);
    const one = await reads(watch);
    const more = Array.from({ length: 12 }, (_, i) => run(uid(), `2026-12-30T${10 + i}:00`, 'garmin'));
    db.tables.athlete_activities.push(...more);
    expect(await reads([...watch, ...more])).toBe(one);
  });
});

it('a run from before the first day keeps the grade it was shown', async () => {
  await setUp('2026-12-20', '2026-12-23');
  expect('2026-12-23' < COPY_MATCH_FROM).toBe(true);
  expect(await page()).toMatchObject({ workoutName: 'ריצה 6' });
  expect((await feed()).get(WATCH)).toMatchObject({ plannedKm: 6 });
});
