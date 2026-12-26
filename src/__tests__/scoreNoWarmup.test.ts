import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { DEFAULT_TOLERANCES } from '@/lib/academy/adherence';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * Row 180, `athlete_score_no_warmup`: the warm-up and the cool-down are not repetitions. 10 km run of a planned 20
 * got 87, for the one repetition that was found was the warm-up. New runs only, from the day in
 * plan-execution/grade-dates.ts, together with row 115; the same score on every screen that has one.
 */
vi.hoisted(() => { process.env.TZ = 'UTC'; });
vi.setConfig({ testTimeout: 60_000 });
vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await o<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: ME, role: 'runner', roles: ['runner'], isStaff: false, isSuperUser: false } }), mayActFor: () => true }));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const ME = uid(), PACK = uid(), PLAN = uid(), RUN = uid();
const FIRST = '2027-02-07', BEFORE = '2027-01-31';
const WARM = 'athlete_score_no_warmup', PARTS = 'athlete_score_all_main_parts';

type Step = Record<string, unknown>;
const step = (type: string, km: number, sec?: number, sec2 = sec): Step => ({ type, durationType: 'distance', durationValue: km * 1000, ...(sec ? { targetType: 'pace', targetPaceMinPerKm: sec, targetPaceMaxPerKm: sec2 } : { targetType: 'no_target' }) });
const times = (n: number, ...inner: Step[]): Step => ({ type: 'interval', durationType: 'open', targetType: 'no_target', repeatCount: n, repeatSteps: inner.map((s, i) => ({ order: i + 1, ...s })) });
const lap = (km: number, sec: number) => ({ distance: km * 1000, duration: Math.round(km * sec), averagePace: sec });
const each = (n: number, sec: number) => Array.from({ length: n }, () => lap(1, sec));
interface Case { km: number; steps: Step[]; laps: Array<ReturnType<typeof lap> & { wktStepIndex?: number; intensityType?: string }>; watch?: object }

const switches = { asked: 0, down: false };
const on = (...keys: string[]) => { for (const feature of keys) db.tables.feature_enablements.push({ feature, scope_type: 'club', scope_id: '*', enabled: true, set_at: '2026-12-01T00:00:00Z' }); };
const at = (iso: string) => vi.setSystemTime(new Date(iso));

/** One Sunday workout and its run. */
function world({ km, steps, laps, watch }: Case, sunday = FIRST) {
  for (const t of ['weekly_plans', 'athlete_activities', 'activity_plan_matches', 'feature_enablements']) db.tables[t].length = 0;
  const parsed = normalizeParsedWorkouts({ workouts: [{ dayOfWeek: 0, name: 'אימון', description: '', distanceMinKm: km, expectedDistanceM: km * 1000, steps: steps.map((s, i) => ({ order: i + 1, ...s })) }] }) as unknown as { workouts: Array<{ workoutKey: string }> };
  db.tables.weekly_plans.push({ id: PLAN, coach_id: COACH_ID, athlete_id: null, week_start_date: sunday, status: 'pushed', created_at: `${sunday}T01:00:00Z`, parsed_workouts: parsed });
  const distance = laps.reduce((t, l) => t + l.distance, 0), duration = laps.reduce((t, l) => t + l.duration, 0);
  db.tables.athlete_activities.push({ id: RUN, athlete_id: ME, start_time: `${sunday}T06:00:00Z`, distance, duration, moving_duration: duration, average_pace: Math.round(duration / (distance / 1000)), activity_type: 'running', source: 'garmin', garmin_activity_id: 1, laps, ...(watch ? { executed_workout: watch } : {}) });
  db.tables.activity_plan_matches.push({ id: uid(), activity_id: RUN, athlete_id: ME, weekly_plan_id: PLAN, workout_key: parsed.workouts[0].workoutKey, group_number: 1, match_method: 'date', score: 90 });
}

const report = async (sunday: string) => (await (await import('@/lib/academy/report')).computeAcademyWeekAdherence({ weekStart: sunday, onlyAthleteId: ME, withExecution: true })).athletes[0].week;
const page = async (sunday: string) => (await import('@/app/api/academy/segments/route')).GET(new Request(`http://x/api/academy/segments?verdict=1&athleteId=${ME}&date=${sunday}&activityId=${RUN}`) as never).then((r) => r.json());
/** Everything each reader answers about the run. */
const PLACES: Record<string, (sunday: string) => Promise<{ score: number | null; all: unknown }>> = {
  'the feed, the coach table, the share card': async () => { const v = (await (await import('@/lib/feed/plan-verdicts')).loadFeedPlanVerdicts(db.client, db.tables.athlete_activities as never, { athleteId: ME, isStaff: true })).get(RUN); return { score: v?.score ?? null, all: v }; },
  'the run page': async (sunday) => { const v = await page(sunday); return { score: v.verdict?.score ?? null, all: v }; },
  'plan-execution, many runs': async () => { const [v] = await (await import('@/lib/plan-execution/resolve')).resolveExecutionSummaries(db.client, [RUN], DEFAULT_TOLERANCES); return { score: v.score, all: v }; },
  'plan-execution, one run, and the push': async () => { const v = await (await import('@/lib/plan-execution/resolve')).resolveExecutionVerdict(db.client, RUN, DEFAULT_TOLERANCES, { readOnly: true }); return { score: v!.score, all: v }; },
  "the academy's week": async (sunday) => { const w = await report(sunday); return { score: w.workouts[0].execution?.score ?? null, all: w }; },
  "the academy's weekly average": async (sunday) => { const w = await report(sunday); return { score: w.avgAccuracy == null ? null : Math.round(w.avgAccuracy * 100), all: w }; },
};
const scores = async (sunday = FIRST) => { const out: Record<string, number | null> = {}; for (const [k, f] of Object.entries(PLACES)) out[k] = (await f(sunday)).score; return out; };
const everything = async (sunday = FIRST) => { const out: Record<string, unknown> = {}; for (const [k, f] of Object.entries(PLACES)) out[k] = (await f(sunday)).all; return JSON.stringify(out); };

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-02-09T09:00:00+02:00') });
  await import('@/lib/feed/plan-verdicts'); await import('@/app/api/academy/segments/route');
}, 120_000);
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
  Object.assign(switches, { asked: 0, down: false });
  db = createMemoryDb({ schema: SCHEMA });
  db.tables.groups.push({ id: PACK, name: 'Group 1', coach_id: COACH_ID });
  db.tables.athletes.push({ id: ME, coach_id: COACH_ID, name: 'R', group_id: PACK, status: 'active', approved: true, is_academy: true, created_at: '2025-01-01T00:00:00Z' });
  const from = db.client.from.bind(db.client);
  db.client.from = ((t: string) => {
    const q = from(t);
    if (t !== 'feature_enablements') return q;
    const within = q.in.bind(q);
    q.in = (c: string, v: string[]) => {
      const r = within(c, v);
      if (!v.includes(WARM) && !v.includes(PARTS)) return r;
      switches.asked += 1;
      return switches.down ? { then: (ok: (x: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok) } : r;
    };
    return q;
  }) as never;
});
afterEach(() => { vi.restoreAllMocks(); at('2027-02-09T09:00:00+02:00'); });

const jog = step('recovery', 0.4);
const TEN_OF_20: Case = { km: 20, steps: [step('warmup', 2, 330), step('active', 18, 265)], laps: [lap(2, 330), ...each(8, 265)] };
const FULL_20: Case = { km: 20, steps: TEN_OF_20.steps, laps: [lap(2, 330), ...each(18, 265)] };
const SIX_1000 = [step('warmup', 2, 330), times(6, step('interval', 1, 230), jog), step('cooldown', 2, 330)];
const reps = (n: number, sec: number) => Array.from({ length: n }, () => [lap(1, sec), lap(0.4, 420)]).flat();
const watchLaps = (sec: number) => [{ ...lap(2, 330), wktStepIndex: 0, intensityType: 'WARMUP' }, ...each(8, sec).map((l) => ({ ...l, wktStepIndex: 1, intensityType: 'ACTIVE' }))];
const watchSteps = (km: number) => ({ name: 'x', createdAt: null, steps: [{ stepIndex: 0, intensity: 'WARMUP', durationType: 'DISTANCE', distanceM: 2000, paceMin: 330, paceMax: 330 }, { stepIndex: 1, intensity: 'ACTIVE', durationType: 'DISTANCE', distanceM: km * 1000, paceMin: 265, paceMax: 265 }] });
/** The example in the owner's list: "10 km of a planned 20 gets 87". */
const OWNERS: Case = { km: 20, steps: [step('warmup', 2, 330), step('active', 15, 265), step('cooldown', 3)], laps: watchLaps(278), watch: watchSteps(15) };
/** Such a run with no workout on the watch, and less than half of the main part. */
const PLAIN: Case = { km: 20, steps: [step('warmup', 2, 330), step('active', 17, 265), step('cooldown', 1)], laps: [lap(2, 330), ...each(8, 278)] };
const OTHER_WATCH = { name: 'y', createdAt: null, steps: [
  ...watchSteps(2).steps, { stepIndex: 2, intensity: 'RECOVERY', durationType: 'DISTANCE', distanceM: 400 },
  { stepIndex: 3, intensity: null, durationType: 'REPEAT_UNTIL_STEPS_CMPLT', repeatFrom: 1, iterations: 3 },
] };
const CASES: Record<string, Case> = {
  'from the watch: 20 km (2 warm-up, 15 at pace, 3 free), 10 run, the pace 3 s over the limit': OWNERS,
  'by laps: 20 km (2 warm-up, 17 at pace, 1 free), 10 run, the pace 3 s over the limit': PLAIN,
  'planned 20 km (2 warm-up, 18 at pace), 10 run at the pace': TEN_OF_20,
  'the same, all 20 as asked': FULL_20,
  '6 x 1000, all as asked': { km: 12.4, steps: SIX_1000, laps: [lap(2, 330), ...reps(6, 230), lap(2, 330)] },
  '6 x 1000, the repetitions 17 s slow (7 over the limit), warm-up and cool-down as asked': { km: 12.4, steps: SIX_1000, laps: [lap(2, 330), ...reps(6, 247), lap(2, 330)] },
  '6 x 1000 as asked, the warm-up and cool-down much slower': { km: 12.4, steps: SIX_1000, laps: [lap(2, 390), ...reps(6, 230), lap(2, 390)] },
  '6 x 1000, stopped after 4': { km: 12.4, steps: SIX_1000, laps: [lap(2, 330), ...reps(4, 230), lap(2, 330)] },
  '10 km then 5 km faster, the 5 km 30 s slow': { km: 19, steps: [step('warmup', 2, 330), step('active', 10, 240), step('active', 5, 220), step('cooldown', 2, 330)], laps: [...each(2, 330), ...each(10, 240), ...each(5, 250), ...each(2, 330)] },
  'warm-up with a pace, the work with none': { km: 12, steps: [step('warmup', 2, 330), step('active', 10)], laps: [lap(2, 330), lap(10, 290)] },
  '6 x 1000, a warm-up with no pace': { km: 12.4, steps: [step('warmup', 2), times(6, step('interval', 1, 230), jog), step('cooldown', 2)], laps: [lap(2, 330), ...reps(6, 236), lap(2, 330)] },
  'from the watch: 20 km (2 warm-up, 18 at pace), 10 run': {
    ...TEN_OF_20, laps: watchLaps(265), watch: watchSteps(18),
  },
  'by laps: the same 20 km, only 2.5 of the 17 run': { ...PLAIN, laps: [...each(4, 265).map((l, i) => (i < 2 ? lap(1, 330) : l)), lap(0.5, 265)] },
  'a warm-up with a pace, the work with none, 5 of 12 run and no warm-up found': { km: 12, steps: [step('warmup', 2, 330), step('active', 10)], laps: each(5, 300) },
  'the watch ran another workout (2 easy, 3 x 2 km), 9 of the planned 20 run': {
    ...PLAIN, watch: OTHER_WATCH,
    laps: [{ ...lap(2, 330), wktStepIndex: 0, intensityType: 'WARMUP' }, ...Array.from({ length: 3 }, () => [{ ...lap(2, 278), wktStepIndex: 1, intensityType: 'ACTIVE' }, { ...lap(0.4, 420), wktStepIndex: 2, intensityType: 'RECOVERY' }]).flat()],
  },
  'by laps: the same 20 km, only the warm-up run': { ...PLAIN, laps: [lap(1, 330), lap(1, 330)] },
  'an easy 10 km, no parts': { km: 10, steps: [step('active', 10, 320, 340)], laps: each(9, 330) },
};

const all = (score: number | null) => Object.fromEntries(Object.keys(PLACES).map((k) => [k, score]));

/** Before on the feed and the run page, before on the other screens, and after on all of them. */
const TABLE: Array<[string, number | null, number | null, number | null]> = [
  ['from the watch: 20 km (2 warm-up, 15 at pace, 3 free), 10 run, the pace 3 s over the limit', 87, 77, 56],
  ['by laps: 20 km (2 warm-up, 17 at pace, 1 free), 10 run, the pace 3 s over the limit', 77, 77, 56],
  ['planned 20 km (2 warm-up, 18 at pace), 10 run at the pace', 84, 84, 46],
  ['the same, all 20 as asked', 100, 100, 100],
  ['6 x 1000, all as asked', 100, 100, 100],
  ['6 x 1000, the repetitions 17 s slow (7 over the limit), warm-up and cool-down as asked', 88, 88, 84],
  ['6 x 1000 as asked, the warm-up and cool-down much slower', 83, 83, 100],
  ['6 x 1000, stopped after 4', 77, 77, 72],
  ['10 km then 5 km faster, the 5 km 30 s slow', 100, null, 93],
  ['warm-up with a pace, the work with none', 100, 100, 100],
  ['6 x 1000, a warm-up with no pace', 100, 100, 100],
  ['from the watch: 20 km (2 warm-up, 18 at pace), 10 run', 85, 84, 49],
  ['by laps: the same 20 km, only 2.5 of the 17 run', null, null, null],
  ['a warm-up with a pace, the work with none, 5 of 12 run and no warm-up found', null, null, null],
  ['the watch ran another workout (2 easy, 3 x 2 km), 9 of the planned 20 run', 74, 74, 52],
  ['by laps: the same 20 km, only the warm-up run', null, null, null],
  ['an easy 10 km, no parts', 100, 100, 100],
];
it('the table names every workout', () => { expect(TABLE.map(([name]) => name)).toEqual(Object.keys(CASES)); });
it.each(TABLE)('%s: %s (%s) before, %s after, on every screen', async (name, feed, others, after) => {
  world(CASES[name]);
  expect(Object.values(await scores())).toEqual([feed, feed, others, others, others, others]);
  on(PARTS, WARM);
  expect(await scores()).toEqual(all(after));
});

describe('which runs, and when', () => {
  it('each switch alone: row 180 alone gives one score everywhere too', async () => {
    world(OWNERS); on(WARM);
    expect(await scores()).toEqual(all(56));
  });

  it('switched off: the same text everywhere as before the day', async () => {
    for (const c of Object.values(CASES)) {
      world(c); at('2027-02-05T23:59:00+02:00'); const without = await everything();
      at('2027-02-09T09:00:00+02:00'); expect(await everything()).toBe(without);
    }
  });

  it('a run from before the day: the same text with both switches on, also when it is synced again and edited later', async () => {
    for (const c of Object.values(CASES)) {
      world(c, BEFORE); const off = await everything(BEFORE);
      on(PARTS, WARM); expect(await everything(BEFORE)).toBe(off);
      const run = db.tables.athlete_activities[0], laps = run.laps as Case['laps'];
      Object.assign(run, { laps: laps.slice(0, -1), distance: (run.distance as number) - laps.at(-1)!.distance, updated_at: '2027-02-09T08:00:00Z' });
      const onNow = await everything(BEFORE);
      db.tables.feature_enablements.length = 0;
      expect(onNow).toBe(await everything(BEFORE));
    }
  });

  it('up to 5 February nothing is asked, and a read that would fail changes nothing', async () => {
    world(OWNERS); const old = await everything();
    on(PARTS, WARM); switches.asked = 0; switches.down = true; at('2027-02-05T23:59:00+02:00');
    expect(await everything()).toBe(old);
    expect(switches.asked).toBe(0);
  });

  it('after the day a failed read is the old score, on every screen', async () => {
    world(OWNERS); const old = await everything();
    on(PARTS, WARM); switches.asked = 0; switches.down = true;
    expect(await everything()).toBe(old);
    expect(switches.asked).toBeGreaterThan(0);
  });

  it('the two switches are one read', async () => {
    const { scoreRules } = await import('@/lib/plan-execution/score-rules');
    on(WARM); const rules = await scoreRules(db.client);
    expect(switches.asked).toBe(1);
    expect(rules(FIRST)).toEqual({ mainParts: false, workOnly: true });
    expect(rules('2027-02-06')).toEqual({ mainParts: false, workOnly: false });
  });
});

describe('the repetitions without the warm-up', () => {
  const planned = async (...steps: Step[]) => (await import('@/lib/academy/segments')).flattenPlannedSteps({ dayOfWeek: 0, name: 'x', description: '', steps: steps.map((s, i) => ({ order: i + 1, ...s })) } as never);

  it('a warm-up as long and as fast as a repetition is not one more, and its lap is not a missing repetition', async () => {
    const { findPlannedEfforts } = await import('@/lib/academy/segments');
    const plan = await planned(step('warmup', 1, 230), times(6, step('interval', 1, 230), jog));
    expect(findPlannedEfforts(plan, [lap(1, 230), ...reps(6, 230)], 10)).toMatchObject({ neededTotal: 7, foundTotal: 7 });
    expect(findPlannedEfforts(plan, [lap(1, 230), ...reps(6, 230)], 10, true)).toMatchObject({ neededTotal: 6, foundTotal: 6 });
  });

  it('a longer warm-up takes its own lap', async () => {
    const { findPlannedEfforts } = await import('@/lib/academy/segments');
    const plan = await planned(step('warmup', 1.1, 230), times(6, step('interval', 1, 230), jog));
    expect(findPlannedEfforts(plan, [lap(1.1, 230), ...reps(5, 230)], 10, true)).toMatchObject({ neededTotal: 6, foundTotal: 5 });
  });

  it('step by step: the warm-up and the cool-down are shown and are not graded', async () => {
    const { matchLapsToSteps } = await import('@/lib/academy/segments');
    const plan = await planned(...SIX_1000), laps = CASES['6 x 1000, all as asked'].laps;
    const before = matchLapsToSteps(plan, laps, { paceSec: 10 }), after = matchLapsToSteps(plan, laps, { paceSec: 10, workOnly: true });
    expect([before.gradedCount, after.gradedCount, after.onTargetCount]).toEqual([8, 6, 6]);
    expect(after.segments.map((s) => ({ ...s, graded: 0 }))).toEqual(before.segments.map((s) => ({ ...s, graded: 0 })));
  });

  it('a plan whose only step is called a warm-up is graded as before', async () => {
    const c: Case = { km: 8, steps: [step('warmup', 8, 330)], laps: each(8, 330) };
    world(c); const before = await scores(); on(PARTS, WARM);
    expect(await scores()).toEqual(before);
    expect(before['the run page']).toBe(100);
  });
});
