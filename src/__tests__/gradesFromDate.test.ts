import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * Two grading rules for new runs only, each with a switch and a first day (plan-execution/grade-dates.ts):
 * row 90, Saturday's workout done on Sunday from the watch is Saturday's; row 115, the score is over all the main parts.
 * Before the first day, and with no first day, every grade is the same text as without them.
 */
vi.hoisted(() => { process.env.TZ = 'UTC'; });
vi.setConfig({ testTimeout: 60_000 });
const dates = vi.hoisted(() => ({ late: null as string | null, parts: null as string | null, rule: null as string | null }));
vi.mock('@/lib/plan-execution/grade-dates', () => ({ get DAY_LATE_FROM() { return dates.late; }, get MAIN_PARTS_FROM() { return dates.parts; } }));
vi.mock('@/lib/plans/club-week-from', async (o) => ({ ...(await o<object>()), get CLUB_WEEK_RULE_FROM() { return dates.rule; } }));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const PACK = uid(), RUNNERS = [uid(), uid(), uid(), uid()], ME = RUNNERS[0];
const WEEK = '2026-12-13', SAT = '2026-12-19', SUN = '2026-12-20';
const OLD = uid(), NEW = uid(), RUN = uid();
const work = (dayOfWeek: number, km: number) => ({
  dayOfWeek, name: 'ריצה', description: '', distanceMinKm: km, expectedDistanceM: km * 1000,
  steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: km * 1000, targetType: 'no_target' }],
});
const plan = (id: string, week: string, ...workouts: object[]) => db.tables.weekly_plans.push({
  id, coach_id: COACH_ID, athlete_id: null, week_start_date: week, status: 'pushed', created_at: `${week}T10:00:00Z`, parsed_workouts: normalizeParsedWorkouts({ workouts }),
});
const run = (id: string, at: string, km: number, o: Record<string, unknown> = {}) => db.tables.athlete_activities.push({
  id, athlete_id: ME, start_time: `${at}:00Z`, distance: km * 1000, duration: km * 300, moving_duration: km * 300, average_pace: 300, activity_type: 'running', source: 'garmin', garmin_activity_id: db.tables.athlete_activities.length + 1, ...o,
});
const keyOf = (id: string, i = 0) => (db.tables.weekly_plans.find((p) => p.id === id)!.parsed_workouts as { workouts: Array<{ workoutKey: string }> }).workouts[i].workoutKey;
const sent = (planId: string, garmin: string) => db.tables.workout_deliveries.push({ id: uid(), plan_id: planId, athlete_id: ME, workout_key: keyOf(planId), garmin_workout_id: garmin, workout_date: SAT, status: 'success' });
const on = (feature: string) => db.tables.feature_enablements.push({ feature, scope_type: 'club', scope_id: '*', enabled: true, set_at: '2026-12-01T00:00:00Z' });
const match = async () => (await import('@/lib/plans/match-athlete-activities')).matchAthleteActivities(db.client, ME);
const ties = () => db.tables.activity_plan_matches.map((m) => [m.activity_id, m.weekly_plan_id === OLD ? 'old' : 'new', m.workout_key, m.match_method]).sort();

type W = { date: string; completed: boolean; actual?: { id: string } | null };
const rows = (w: W[]) => w.map((x) => [x.date, x.completed ? x.actual!.id : null]);
const grid = async () => (await (await import('@/lib/coach/graded-weeks-server')).loadGradedWeeks(db.client, { weeks: [WEEK, SUN], runsTo: '2026-12-22', scope: new Set([ME]) }))[0].weeks.map((w) => rows(w.adh.workouts));
const gridOfOldWeek = async () => (await (await import('@/lib/coach/graded-weeks-server')).loadGradedWeeks(db.client, { weeks: [WEEK], runsTo: SAT, scope: new Set([ME]) }))[0];
const report = async (weekStart: string) => rows((await (await import('@/lib/academy/report')).computeAcademyWeekAdherence({ weekStart, onlyAthleteId: ME })).athletes[0].week.workouts);
const history = async () => (await import('@/lib/academy/report')).computeAthleteWeekHistory({ athleteId: ME, fromWeek: WEEK, toWeek: SUN });
const roster = async (week: string) => (await (await import('@/lib/coach/roster-server')).computeRoster(db.client, { onlyAthleteId: ME, week })).runners[0].accuracy.at(-1)!.done;
const pack = async (week: string) => (await (await import('@/lib/club/pack-week')).loadPackWeekAggregate(db.client, PACK, { week, drafts: true }))!;
const feed = async (ids: string[]) => (await import('@/lib/feed/plan-verdicts')).loadFeedPlanVerdicts(db.client, db.tables.athlete_activities.filter((r) => ids.includes(r.id as string)) as never, { athleteId: ME, isStaff: true });

beforeAll(async () => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-22T09:00:00+02:00') }); await import('@/lib/coach/roster-server'); await import('@/lib/feed/plan-verdicts'); }, 120_000);
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
  dates.late = null; dates.parts = null; dates.rule = null;
  db = createMemoryDb({ schema: SCHEMA });
  db.tables.groups.push({ id: PACK, name: 'Group 1', coach_id: COACH_ID });
  for (const id of RUNNERS) db.tables.athletes.push({ id, coach_id: COACH_ID, name: 'R', group_id: PACK, status: 'active', approved: true, is_academy: true, created_at: '2025-01-01T00:00:00Z' });
});

it('ships with no first day, so both are off whatever the switches say', async () => {
  const real = await vi.importActual<typeof import('@/lib/plan-execution/grade-dates')>('@/lib/plan-execution/grade-dates');
  expect({ ...real }).toEqual({ DAY_LATE_FROM: null, MAIN_PARTS_FROM: null });
});

describe("row 90: Saturday's 20 km done on Sunday, from the watch", () => {
  beforeEach(() => {
    plan(OLD, WEEK, work(6, 20)); plan(NEW, SUN, work(0, 10), work(6, 25));
    sent(OLD, 'g-sat');
  });
  const all = async () => ({ grid: await grid(), old: await report(WEEK), now: await report(SUN), history: await history(), roster: [await roster(WEEK), await roster(SUN)], pack: [await pack(WEEK), await pack(SUN)], feed: [...await feed([RUN])] });
  const start = (day: string | null, enabled = true) => { dates.late = day; if (enabled) on('athlete_saturday_run_on_sunday'); };

  it("it is Saturday's on every screen, and not Sunday's; the km stay where they were run", async () => {
    start(SUN);
    run(RUN, `${SUN}T06:00`, 20, { garmin_workout_id: 'g-sat' });
    await match();
    expect(ties()).toEqual([[RUN, 'old', keyOf(OLD), 'garmin_workout']]);
    expect(await grid()).toEqual([[[SAT, RUN]], [[SUN, null], ['2026-12-26', null]]]);
    expect(rows((await gridOfOldWeek()).weeks[0].adh.workouts)).toEqual([[SAT, RUN]]);
    expect((await gridOfOldWeek()).runs).toEqual([]);
    expect(await report(WEEK)).toEqual([[SAT, RUN]]);
    expect(await report(SUN)).toEqual([[SUN, null], ['2026-12-26', null]]);
    expect(await history()).toMatchObject([{ completedCount: 1, ranM: 0 }, { completedCount: 0, ranM: 20_000 }]);
    expect([await roster(WEEK), await roster(SUN)]).toEqual([1, 0]);
    expect([(await pack(WEEK)).sessionsDone, (await pack(SUN)).sessionsDone, (await pack(WEEK)).kmDone]).toEqual([1, 0, 0]);
    expect((await feed([RUN])).get(RUN)).toMatchObject({ plannedKm: 20, score: 100 });
  });

  it("Sunday's own run is still Sunday's, and a second look changes nothing", async () => {
    start(SUN);
    const mine = uid();
    run(RUN, `${SUN}T06:00`, 20, { garmin_workout_id: 'g-sat' }); run(mine, `${SUN}T18:00`, 10);
    await match(); const first = ties();
    expect(first).toEqual([[RUN, 'old', keyOf(OLD), 'garmin_workout'], [mine, 'new', keyOf(NEW), 'auto']].sort());
    await match(); expect(ties()).toEqual(first);
    // The record of what was sent is gone: the tie stands.
    db.tables.workout_deliveries.length = 0;
    await match(); expect(ties()).toEqual(first);
    expect(await grid()).toEqual([[[SAT, RUN]], [[SUN, mine], ['2026-12-26', null]]]);
  });

  it("it was saved as Sunday's before the rule: the row moves, with what the runner said", async () => {
    run(RUN, `${SUN}T06:00`, 11, { garmin_workout_id: 'g-sat' });
    await match();
    expect(ties()).toEqual([[RUN, 'new', keyOf(NEW), 'auto']]);
    const row = db.tables.activity_plan_matches[0]; row.ran_lane = 2; const id = row.id;
    start(SUN); await match();
    expect(ties()).toEqual([[RUN, 'old', keyOf(OLD), 'garmin_workout']]);
    expect(db.tables.activity_plan_matches[0]).toMatchObject({ id, ran_lane: 2 });
  });

  it('a runner with a week of their own and no pack: every sync leaves it Saturday\'s, with what the runner said', async () => {
    dates.rule = WEEK;
    Object.assign(db.tables.athletes.find((a) => a.id === ME)!, { group_id: null });
    for (const p of db.tables.weekly_plans) p.athlete_id = ME;
    start(SUN);
    run(RUN, `${SUN}T06:00`, 11, { garmin_workout_id: 'g-sat' });
    await match();
    expect(ties()).toEqual([[RUN, 'old', keyOf(OLD), 'garmin_workout']]);
    const row = db.tables.activity_plan_matches[0]; row.ran_lane = 2; const id = row.id;
    for (let sync = 0; sync < 2; sync += 1) {
      await match();
      expect(ties()).toEqual([[RUN, 'old', keyOf(OLD), 'garmin_workout']]);
      expect(db.tables.activity_plan_matches[0]).toMatchObject({ id, ran_lane: 2 });
    }
  });

  it('the switch could not be read: the sync stops and nothing it saved is lost, and the packs still answer', async () => {
    start(SUN);
    run(RUN, `${SUN}T06:00`, 20, { garmin_workout_id: 'g-sat' });
    await match();
    db.tables.activity_plan_matches[0].ran_lane = 2;
    const before = JSON.stringify(db.tables.activity_plan_matches);
    vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {});
    const from = db.client.from.bind(db.client);
    vi.spyOn(db.client, 'from').mockImplementation(((t: string) => {
      if (t !== 'feature_enablements') return from(t);
      const q: unknown = new Proxy({}, { get: (_o, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok) : () => q) });
      return q;
    }) as never);
    await expect(match()).rejects.toThrow('could not be read');
    expect(JSON.stringify(db.tables.activity_plan_matches)).toBe(before);
    expect((await pack(WEEK)).sessionsDone).toBe(0);
    vi.restoreAllMocks();
  });

  it("the club summary: the run's Strava copy is not Sunday's run beside it", async () => {
    const lastTwo = async () => (await (await import('@/lib/club/summary')).loadClubSummary(db.client, { isStaff: true })).adherence.byPack[0].pct.slice(-2);
    run(RUN, `${SUN}T06:00`, 20, { garmin_workout_id: 'g-sat' });
    run(uid(), `${SUN}T06:01`, 20, { source: 'strava', garmin_activity_id: null });
    await match(); expect(await lastTwo()).toEqual([0, 25]);
    start(SUN); await match();
    expect(await lastTwo()).toEqual([25, 0]);
  });

  it.each<[string, () => void]>([
    ['no workout of the watch', () => run(RUN, `${SUN}T06:00`, 20)],
    ['two days late', () => run(RUN, '2026-12-21T06:00', 20, { garmin_workout_id: 'g-sat' })],
    ['Saturday was run', () => { run(uid(), `${SAT}T06:00`, 20); run(RUN, `${SUN}T06:00`, 20, { garmin_workout_id: 'g-sat' }); }],
    ['a person said it is not of the plan', () => {
      run(RUN, `${SUN}T06:00`, 20, { garmin_workout_id: 'g-sat' });
      db.tables.activity_plan_matches.push({ id: uid(), activity_id: RUN, athlete_id: ME, weekly_plan_id: NEW, workout_key: `none:${RUN}`, group_number: 1, match_method: 'manual', score: 100 });
    }],
  ])("%s: not Saturday's", async (_n, given) => {
    start(SUN); given(); await match();
    expect(ties().filter(([id, week]) => id === RUN && week === 'old')).toEqual([]);
  });

  it.each<[string, string | null, boolean]>([['no first day', null, true], ['a run from before the first day', '2026-12-27', true], ['the switch is off', SUN, false]])('%s: every grade is the same text as without the rule', async (_n, day, enabled) => {
    run(RUN, `${SUN}T06:00`, 20, { garmin_workout_id: 'g-sat' });
    await match(); const before = JSON.stringify([ties(), await all()]);
    start(day, enabled); await match();
    expect(JSON.stringify([ties(), await all()])).toBe(before);
  });
});

describe('row 115: 10 km at 4:00 and then 5 km at 3:40', () => {
  const step = (order: number, type: string, km: number, sec?: number) => ({ order, type, durationType: 'distance', durationValue: km * 1000, ...(sec ? { targetType: 'pace', targetPaceMinPerKm: sec, targetPaceMaxPerKm: sec } : { targetType: 'no_target' }) });
  const lap = (sec: number) => ({ distance: 1000, duration: sec, averagePace: sec });
  /** The 10 km as asked, the 5 km at `second`. */
  const go = (second: number) => {
    plan(NEW, SUN, { dayOfWeek: 0, name: 'טמפו', description: '', distanceMinKm: 19, expectedDistanceM: 19_000, steps: [step(1, 'warmup', 2), step(2, 'active', 10, 240), step(3, 'active', 5, 220), step(4, 'cooldown', 2)] });
    const laps = [330, 330, ...Array(10).fill(240), ...Array(5).fill(second), 330, 330].map(lap);
    const duration = laps.reduce((t, l) => t + l.duration, 0);
    run(RUN, `${SUN}T06:00`, 19, { laps, duration, moving_duration: duration, average_pace: Math.round(duration / 19) });
  };
  const start = (day: string | null, enabled = true) => { dates.parts = day; if (enabled) on('athlete_score_all_main_parts'); };
  const grade = async () => (await feed([RUN])).get(RUN)!;

  it('the second part counts, by its length', async () => {
    go(260); expect(await grade()).toMatchObject({ score: 100, direction: 'on_target' });
    start(SUN);
    const now = await grade();
    expect(now.score).toBeLessThan(100);
    expect(now.score).toBeGreaterThan(50);
    expect(now.direction).toBe('too_slow');
    expect(now.mainBlock).toEqual({ plannedKm: 10, ranKm: 10 });
  });

  it('both as asked: a full score', async () => { go(220); start(SUN); expect(await grade()).toMatchObject({ score: 100, direction: 'on_target' }); });

  it.each<[string, string | null, boolean]>([['no first day', null, true], ['a run from before the first day', '2026-12-21', true], ['the switch is off', SUN, false]])('%s: the same text as without the rule', async (_n, day, enabled) => {
    go(260); const before = JSON.stringify(await grade());
    start(day, enabled);
    expect(JSON.stringify(await grade())).toBe(before);
  });
});

describe('buildVerdict with main parts', () => {
  it('one part, or none: the same text', async () => {
    const { buildVerdict } = await import('@/lib/plan-execution/verdict');
    const { assessWorkout, buildPlannedWorkout } = await import('@/lib/academy/adherence');
    const w = normalizeParsedWorkouts({ workouts: [{ ...work(0, 10), steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 10_000, targetType: 'pace', targetPaceMinPerKm: 280, targetPaceMaxPerKm: 285 }] }] }) as { workouts: never[] };
    const adherence = assessWorkout(buildPlannedWorkout(w.workouts[0], SUN), { id: 'r', date: SUN, distance: 10_000, duration: 3000, averagePace: 300 }, { distance: 0.15, duration: 0.15, paceSec: 5 });
    const base = { activityId: 'r', athleteId: 'a', adherence, segments: null };
    const part = { label: 'x', lengthM: 1000, plannedMin: 200, plannedMax: 200, actual: 300 };
    for (const mainParts of [undefined, null, [], [part]]) expect(JSON.stringify(buildVerdict({ ...base, mainParts }))).toBe(JSON.stringify(buildVerdict(base)));
    expect(buildVerdict({ ...base, mainParts: [part, { ...part, actual: 200 }] }).mainParts).toHaveLength(2);
  });
});
