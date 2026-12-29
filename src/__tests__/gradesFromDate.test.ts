import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
const dates = vi.hoisted(() => ({ late: null as string | null, parts: null as string | null, side: null as string | null, rule: null as string | null }));
vi.mock('@/lib/plan-execution/grade-dates', () => ({ get DAY_LATE_FROM() { return dates.late; }, get MAIN_PARTS_FROM() { return dates.parts; }, get NO_WARMUP_FROM() { return dates.side; }, ONE_TRUTH_FROM: null }));
vi.mock('@/lib/plans/club-week-from', async (o) => ({ ...(await o<object>()), get CLUB_WEEK_RULE_FROM() { return dates.rule; } }));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await o<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: ME, role: 'runner', roles: ['runner'], isStaff: false, isSuperUser: false } }), mayActFor: () => true }));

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
  dates.late = null; dates.parts = null; dates.side = null; dates.rule = null;
  db = createMemoryDb({ schema: SCHEMA });
  db.tables.groups.push({ id: PACK, name: 'Group 1', coach_id: COACH_ID });
  for (const id of RUNNERS) db.tables.athletes.push({ id, coach_id: COACH_ID, name: 'R', group_id: PACK, status: 'active', approved: true, is_academy: true, created_at: '2025-01-01T00:00:00Z' });
});

it('all ship with one Sunday as their first day, rows 115 and 180 with the same one', async () => {
  const real = await vi.importActual<typeof import('@/lib/plan-execution/grade-dates')>('@/lib/plan-execution/grade-dates');
  expect({ ...real }).toEqual({ DAY_LATE_FROM: '2027-02-07', MAIN_PARTS_FROM: '2027-02-07', NO_WARMUP_FROM: '2027-02-07', ONE_TRUTH_FROM: '2027-02-07' });
  expect(new Date(`${real.DAY_LATE_FROM}T12:00:00Z`).getUTCDay()).toBe(0);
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

  describe('the run arrived twice: from the watch, and a copy a minute later', () => {
    const COPY = uid();
    const twice = (km = 20) => { run(RUN, `${SUN}T06:00`, km, { garmin_workout_id: 'g-sat' }); run(COPY, `${SUN}T06:01`, km, { source: 'strava' }); };
    const row = (activity_id: string, weekly_plan_id: string, workout_key: string, match_method: string, o: object = {}) => db.tables.activity_plan_matches.push({ id: uid(), activity_id, athlete_id: ME, weekly_plan_id, workout_key, group_number: 1, match_method, score: 100, ...o });
    /** The run page's answer. */
    const page = async (id: string) => {
      const res = await (await import('@/app/api/academy/segments/route')).GET(new Request(`https://x.test/api/academy/segments?activityId=${id}&bands=1&verdict=1`, { headers: { authorization: 'Bearer test' } }));
      expect(res.status).toBe(200);
      return res.json();
    };
    /** This week's workout of `name`, in the feed and on the run page. */
    const gradedAs = async (name: string, plannedKm: number, ...ids: string[]) => {
      const now = db.tables.weekly_plans.find((p) => p.id === NEW)!, names: Record<number, string> = { 0: 'א', 3: 'ד', 6: 'ז' };
      for (const w of (now.parsed_workouts as { workouts: Array<{ dayOfWeek: number; name: string }> }).workouts) w.name = names[w.dayOfWeek];
      for (const id of ids) {
        expect((await feed([id])).get(id)).toMatchObject({ plannedKm });
        expect((await page(id)).workoutName).toBe(name);
      }
    };
    /** Last week had a Sunday workout too, 5 km: what a Saturday run must never be graded by. */
    const gradedAsSaturday = async (...ids: string[]) => {
      const old = db.tables.weekly_plans.find((p) => p.id === OLD)!, both = normalizeParsedWorkouts({ workouts: [{ ...work(0, 5), name: 'ראשון' }, { ...work(6, 20), name: 'שבת' }] }) as unknown as { workouts: Array<{ workoutKey: string }> };
      const before = old.parsed_workouts; old.parsed_workouts = both;
      expect(both.workouts[1].workoutKey).toBe((before as typeof both).workouts[0].workoutKey);
      for (const id of ids) {
        expect((await feed([id])).get(id)).toMatchObject({ plannedKm: 20, score: 100 });
        const answer = await page(id);
        expect(answer.workoutName).toBe('שבת');
        expect(answer.verdict).toMatchObject({ score: 100 });
      }
      old.parsed_workouts = before;
    };
    const isSaturdays = async (tied: string) => {
      expect(ties()).toEqual([[tied, 'old', keyOf(OLD), 'garmin_workout']]);
      expect(await grid()).toEqual([[[SAT, RUN]], [[SUN, null], ['2026-12-26', null]]]);
      expect([await report(WEEK), await report(SUN)]).toEqual([[[SAT, RUN]], [[SUN, null], ['2026-12-26', null]]]);
      expect([await roster(WEEK), await roster(SUN)]).toEqual([1, 0]);
      expect([(await pack(WEEK)).sessionsDone, (await pack(SUN)).sessionsDone]).toEqual([1, 0]);
      await gradedAsSaturday(RUN, COPY);
    };
    const computed = async (id: string) => (await (await import('@/lib/plans/match-athlete-activities')).findComputedActivityMatch(db.client, id, ME));

    it("one tie, Saturday's, and the copy is not this week's run; again and again", async () => {
      start(SUN); twice(); await match(); await isSaturdays(RUN);
      await match(); await isSaturdays(RUN);
      for (const id of [RUN, COPY]) expect(await computed(id)).toMatchObject({ weeklyPlanId: OLD, workoutKey: keyOf(OLD) });
    });
    it('only the copy names the workout, and it was here first: it keeps the row and what the runner said', async () => {
      start(SUN);
      run(COPY, `${SUN}T06:01`, 20, { source: 'strava', garmin_workout_id: 'g-sat' });
      await match(); const row = db.tables.activity_plan_matches[0]; row.ran_lane = 2; const id = row.id;
      run(RUN, `${SUN}T06:00`, 20);
      await match(); await match();
      await isSaturdays(COPY);
      expect(db.tables.activity_plan_matches[0]).toMatchObject({ id, ran_lane: 2 });
    });
    it("the kept one was this week's before the rule: its row moves, with what the runner said", async () => {
      run(RUN, `${SUN}T06:00`, 11); run(COPY, `${SUN}T06:01`, 11, { source: 'strava', garmin_workout_id: 'g-sat' });
      await match(); expect(ties().map((t) => t[1])).toEqual(['new']);
      const row = db.tables.activity_plan_matches[0]; expect(row.activity_id).toBeTruthy(); row.ran_lane = 2; const id = row.id;
      start(SUN); await match();
      expect(ties()).toEqual([[row.activity_id, 'old', keyOf(OLD), 'garmin_workout']]);
      expect(db.tables.activity_plan_matches[0]).toMatchObject({ id, ran_lane: 2 });
    });
    it("a person said the kept one is not of the plan: the copy does not make it Saturday's", async () => {
      start(SUN); run(RUN, `${SUN}T06:00`, 20); run(COPY, `${SUN}T06:01`, 20, { source: 'strava', garmin_workout_id: 'g-sat' });
      db.tables.activity_plan_matches.push({ id: uid(), activity_id: RUN, athlete_id: ME, weekly_plan_id: NEW, workout_key: `none:${RUN}`, group_number: 1, match_method: 'manual', score: 100 });
      await match();
      expect(ties().filter(([, week]) => week === 'old')).toEqual([]);
      db.tables.activity_plan_matches.push({ id: uid(), activity_id: COPY, athlete_id: ME, weekly_plan_id: OLD, workout_key: keyOf(OLD), group_number: 1, match_method: 'garmin_workout', score: 100 });
      const { lateGrades } = await import('@/lib/plan-execution/day-late');
      const late = async () => [...await lateGrades(db.client, SUN, [RUN, COPY].map((id) => ({ id, athlete_id: ME, start_time: `${SUN}T06:00:00Z` })))];
      // Its own week, by what the person said: the copy's old tie is not used for either.
      const byHand = async (id: string) => {
        expect(await late()).toMatchObject([RUN, COPY].map((x) => [x, { week: SUN, on: id, match: { workoutKey: `none:${id}` } }]));
        await gradedAs('א', 10, RUN, COPY);
      };
      await byHand(RUN);
      // The same when it was said of the copy, and the kept one has the watch's tie.
      db.tables.activity_plan_matches.length = 0;
      row(COPY, NEW, `none:${COPY}`, 'manual'); row(RUN, OLD, keyOf(OLD), 'garmin_workout');
      await byHand(COPY);
      expect(await grid()).toEqual([[[SAT, null]], [[SUN, RUN], ['2026-12-26', null]]]);
    });
    it.each([[0, 1], [1, 0]])("matched by hand on number %i, and the other still has the watch's tie to last Saturday: both are graded by hand's workout", async (hand, watch) => {
      start(SUN); twice(); const ids = [RUN, COPY];
      const next = db.tables.weekly_plans.find((p) => p.id === NEW)!;
      next.parsed_workouts = normalizeParsedWorkouts({ workouts: [{ ...work(0, 10), name: 'א' }, { ...work(3, 15), name: 'ד' }, { ...work(6, 25), name: 'ז' }] });
      row(ids[hand], NEW, keyOf(NEW, 1), 'manual'); row(ids[watch], OLD, keyOf(OLD), 'garmin_workout', { ran_lane: 2 });
      await gradedAs('ד', 15, ...ids);
      const { lateGrades } = await import('@/lib/plan-execution/day-late');
      const got = await lateGrades(db.client, SUN, ids.map((id) => ({ id, athlete_id: ME, start_time: `${SUN}T06:00:00Z` })));
      for (const id of ids) expect(got.get(id)).toMatchObject({ week: SUN, on: ids[hand], match: { workoutKey: keyOf(NEW, 1), ranLane: 2 } });
      // By hand to last Saturday itself: that week's workout, not the coming Saturday's.
      db.tables.activity_plan_matches.length = 0;
      row(ids[hand], OLD, keyOf(OLD), 'manual'); row(ids[watch], OLD, keyOf(OLD), 'garmin_workout');
      await gradedAsSaturday(...ids);
    });
    it('three recordings: matched by hand on the third, the tie on the second, nothing on the kept one', async () => {
      start(SUN); twice(); const third = uid(); run(third, `${SUN}T06:02`, 20, { source: 'manual' });
      row(third, NEW, keyOf(NEW), 'manual'); row(COPY, OLD, keyOf(OLD), 'garmin_workout');
      await gradedAs('א', 10, RUN, COPY, third);
    });
    it('the pack the runner said on a third recording counts for each of them', async () => {
      start(SUN); twice(); const third = uid(); run(third, `${SUN}T06:02`, 20, { source: 'manual' });
      row(COPY, OLD, keyOf(OLD), 'garmin_workout'); row(third, NEW, keyOf(NEW), 'auto', { ran_lane: 3 });
      const { lateGrades } = await import('@/lib/plan-execution/day-late');
      for (const id of [RUN, COPY, third]) expect((await lateGrades(db.client, SUN, [{ id, athlete_id: ME, start_time: `${SUN}T06:00:00Z` }])).get(id)).toMatchObject({ week: WEEK, on: COPY, match: { ranLane: 3 } });
    });
    it("the kept one's row still says this week, and the copy's says Saturday: graded as Saturday's", async () => {
      start(SUN); twice();
      row(RUN, NEW, keyOf(NEW), 'auto'); row(COPY, OLD, keyOf(OLD), 'garmin_workout');
      await gradedAsSaturday(RUN, COPY);
      expect(await grid()).toEqual([[[SAT, RUN]], [[SUN, null], ['2026-12-26', null]]]);
      expect(await roster(WEEK)).toBe(1);
    });
    it.each([0, 1, 2])('three recordings, the tie on number %i: each of them is graded as Saturday\'s', async (at) => {
      start(SUN); twice(); const third = uid(); run(third, `${SUN}T06:02`, 20, { source: 'manual' });
      const three = [RUN, COPY, third];
      three.forEach((id, i) => (i === at ? row(id, OLD, keyOf(OLD), 'garmin_workout') : i === (at + 1) % 3 ? row(id, NEW, keyOf(NEW), 'auto') : 0));
      await gradedAsSaturday(...three);
      await match(); expect(ties()).toHaveLength(1);
      await gradedAsSaturday(...three);
    });
    it.each([[0, 1], [1, 0]])('both have a row, and what the runner said is on number %i: it is kept', async (said, other) => {
      start(SUN); twice(); const ids = [RUN, COPY];
      row(ids[said], NEW, keyOf(NEW), 'auto', { ran_lane: 2 }); row(ids[other], OLD, keyOf(OLD), 'garmin_workout');
      await match(); await match();
      expect(ties()).toEqual([[ids[said], 'old', keyOf(OLD), 'garmin_workout']]);
      expect(db.tables.activity_plan_matches[0].ran_lane).toBe(2);
    });
    it('two real runs on Sunday stay two', async () => {
      start(SUN); twice(); const evening = uid(); run(evening, `${SUN}T18:00`, 10); await match();
      expect(ties()).toEqual([[RUN, 'old', keyOf(OLD), 'garmin_workout'], [evening, 'new', keyOf(NEW), 'auto']].sort());
      expect(await grid()).toEqual([[[SAT, RUN]], [[SUN, evening], ['2026-12-26', null]]]);
    });
    it.each<[string, string | null, boolean]>([['no first day', null, true], ['the switch is off', SUN, false]])('%s: every grade and every tie is the same text', async (_n, day, enabled) => {
      twice(); await match(); const before = JSON.stringify([ties(), await all()]);
      start(day, enabled); await match();
      expect(JSON.stringify([ties(), await all()])).toBe(before);
    });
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

describe('row 90, around the first day it ships with', () => {
  const LAST = '2027-01-31', SATURDAY = '2027-02-06', FIRST = '2027-02-07';
  const FLAG = 'athlete_saturday_run_on_sunday';
  /** How often the switch was asked for, and is it answered. */
  const flag = { asked: 0, down: false };
  const at = (iso: string) => vi.setSystemTime(new Date(iso));
  const gridNow = async () => (await (await import('@/lib/coach/graded-weeks-server')).loadGradedWeeks(db.client, { weeks: [LAST, FIRST], runsTo: '2027-02-09', scope: new Set([ME]) }))[0].weeks.map((w) => rows(w.adh.workouts));
  const PATHS: Record<string, () => Promise<unknown>> = {
    'the coach grid': gridNow,
    'the academy report': () => report(FIRST),
    'the week history': async () => (await import('@/lib/academy/report')).computeAthleteWeekHistory({ athleteId: ME, fromWeek: LAST, toWeek: FIRST }),
    'the roster': () => roster(FIRST),
    'the pack page': () => pack(FIRST),
    'the feed': async () => [...await feed([RUN])],
    'the sync': async () => { const r = await match(); return [r, ties()]; },
  };
  /** Saturday's 20 km, done on the Sunday of the second week from the watch. */
  const world = () => {
    db.tables.weekly_plans.length = 0; db.tables.athlete_activities.length = 0;
    plan(OLD, LAST, work(6, 20)); plan(NEW, FIRST, work(0, 10), work(6, 25));
    db.tables.workout_deliveries.push({ id: uid(), plan_id: OLD, athlete_id: ME, workout_key: keyOf(OLD), garmin_workout_id: 'g-sat', workout_date: SATURDAY, status: 'success' });
    run(RUN, `${FIRST}T06:00`, 20, { garmin_workout_id: 'g-sat' });
  };
  beforeEach(async () => {
    dates.late = (await vi.importActual<typeof import('@/lib/plan-execution/grade-dates')>('@/lib/plan-execution/grade-dates')).DAY_LATE_FROM;
    Object.assign(flag, { asked: 0, down: false });
    const from = db.client.from.bind(db.client);
    db.client.from = ((t: string) => {
      const q = from(t);
      if (t !== 'feature_enablements') return q;
      const within = q.in.bind(q);
      q.in = (c: string, v: string[]) => {
        const r = within(c, v);
        if (!v.includes(FLAG)) return r;
        flag.asked += 1;
        return flag.down ? { then: (ok: (x: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok) } : r;
      };
      return q;
    }) as never;
    vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => { vi.restoreAllMocks(); at('2026-12-22T09:00:00+02:00'); });

  it.each(Object.keys(PATHS))('up to 5 February the switch is not asked, and its failed read changes nothing: %s', async (path) => {
    world(); on(FLAG); at('2027-02-05T23:59:00+02:00');
    const day = dates.late;
    dates.late = null; await PATHS[path](); const without = await PATHS[path]();
    dates.late = day; flag.down = true;
    expect(await PATHS[path]()).toEqual(without);
    expect(flag.asked).toBe(0);
  });

  it('from 6 February in Israel it is asked, and a failed read stops, as the rule says', async () => {
    const { dayLateSince } = await import('@/lib/plan-execution/day-late');
    on(FLAG);
    at('2027-02-05T23:59:00+02:00'); expect(await dayLateSince(db.client)).toBeNull();
    at('2027-02-06T00:00:00+02:00'); expect(await dayLateSince(db.client)).toBe(FIRST);
    // The earliest Sunday there is, at UTC+14, begins on Saturday at noon in Israel.
    at('2027-02-07T00:00:00+14:00'); expect(await dayLateSince(db.client)).toBe(FIRST);
    flag.down = true;
    await expect(dayLateSince(db.client)).rejects.toThrow('could not be read');
  });

  it('a runner whose Sunday began while it is still Saturday in Israel: the run is Saturday\'s', async () => {
    world(); on(FLAG); at('2027-02-06T20:00:00+02:00');
    await match();
    expect(ties()).toEqual([[RUN, 'old', keyOf(OLD), 'garmin_workout']]);
  });

  it('after the day: with the switch on Saturday\'s run is Saturday\'s, with it off every answer is the same as with no day', async () => {
    world(); at('2027-02-09T09:00:00+02:00');
    const all = async () => { const out: Record<string, unknown> = {}; await match(); for (const [k, f] of Object.entries(PATHS)) out[k] = await f(); return JSON.stringify(out); };
    const day = dates.late;
    dates.late = null; const without = await all();
    dates.late = day; expect(await all()).toBe(without);
    expect(ties()).not.toContainEqual([RUN, 'old', keyOf(OLD), 'garmin_workout']);
    on(FLAG); await match();
    expect(ties()).toEqual([[RUN, 'old', keyOf(OLD), 'garmin_workout']]);
    expect((await gridNow())[0]).toEqual([[SATURDAY, RUN]]);
  });

  it('the Sunday before the first day keeps its answers, with the switch on and the day passed', async () => {
    plan(OLD, '2027-01-24', work(6, 20)); plan(NEW, LAST, work(0, 10), work(6, 25));
    db.tables.workout_deliveries.push({ id: uid(), plan_id: OLD, athlete_id: ME, workout_key: keyOf(OLD), garmin_workout_id: 'g-sat', workout_date: '2027-01-30', status: 'success' });
    run(RUN, `${LAST}T06:00`, 20, { garmin_workout_id: 'g-sat' });
    at('2027-02-09T09:00:00+02:00');
    const look = async () => { await match(); return JSON.stringify([ties(), await report('2027-01-24'), await report(LAST), await feedOf()]); };
    const feedOf = async () => [...await feed([RUN])];
    const off = await look();
    on(FLAG);
    expect(await look()).toBe(off);
  });
});
