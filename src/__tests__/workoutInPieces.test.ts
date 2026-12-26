import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import type { ParsedWorkout } from '@/lib/ai/types';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { piecesOf, type PieceRun } from '@/lib/plan-execution/pieces';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * Item 149: a warm-up, a main part and a cool-down recorded apart are graded as one workout, by every screen that grades,
 * and no recording that is stored changes. Switch off, or a run from before it: as before.
 */
vi.hoisted(() => { process.env.TZ = 'UTC'; });
vi.setConfig({ testTimeout: 60_000 });
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: RUNNER, isStaff: false, isSuperUser: false, role: 'runner', roles: [] } }),
  mayActFor: () => true,
}));

const RUNNER = uid(), GROUP = uid(), PLAN = uid(), WEEK = '2026-12-20', TUE = '2026-12-22';
const WARM = uid(), MAIN = uid(), COOL = uid();
const step = (type: string, m: number, pace?: number) => ({
  order: 1, type, durationType: 'distance', durationValue: m, ...(pace ? { targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace + 10 } : { targetType: 'no_target' }),
});
const w = (name: string, steps: object[], more: object = {}) => ({ dayOfWeek: 2, name, description: '', steps, ...more }) as unknown as ParsedWorkout;
const tempo = w('טמפו 8 ק״מ', [step('warmup', 2000), step('interval', 8000, 240), step('cooldown', 2000)], { distanceMinKm: 12 });
const easy = w('ריצה קלה', [step('active', 10_000)], { distanceMinKm: 10 });
const wednesday = { ...w('ריצה קלה', [step('active', 8000)], { distanceMinKm: 8 }), dayOfWeek: 3 } as ParsedWorkout;

type Run = PieceRun & Record<string, unknown>;
const run = (id: string, clock: string, km: number, pace = 330, more: object = {}): Run => ({
  id, athlete_id: RUNNER, start_time: `${TUE}T${clock}:00Z`, distance: km * 1000, duration: km * pace, moving_duration: km * pace, average_pace: pace, activity_type: 'running', source: 'garmin', ...more,
});
/** The main part as its own lap: the only laps every one of these screens can grade a tempo by. */
const fast = [{ distance: 8000, duration: 1960, averagePace: 245 }];
/** 06:00 2 km (11 min), 06:15 8 km (33 min), 06:50 2 km. */
const three = () => [run(WARM, '06:00', 2), run(MAIN, '06:15', 8, 245, { laps: fast }), run(COOL, '06:50', 2)];
const ids = (r: Run[], plan: ParsedWorkout[], tied?: (id: string) => string | null) => {
  const p = piecesOf(r, plan, tied);
  return p && [p.before?.id ?? null, p.main.id, p.after?.id ?? null];
};

const on = (set_at = '2026-12-21T09:00:00Z') => db.tables.feature_enablements.push({ feature: 'athlete_workout_pieces', scope_type: 'club', scope_id: '*', enabled: true, set_at });
const plan = (...workouts: ParsedWorkout[]) => db.tables.weekly_plans.push({
  id: PLAN, coach_id: COACH_ID, athlete_id: RUNNER, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-19T10:00:00Z', parsed_workouts: normalizeParsedWorkouts({ workouts }),
});
const ran = (runs: Run[]) => db.tables.athlete_activities.push(...runs.map((r, i) => ({ garmin_activity_id: 9000 + i, ...r })));
const week = async () => (await (await import('@/lib/academy/report')).computeAcademyWeekAdherence({ weekStart: WEEK, onlyAthleteId: RUNNER, withExecution: true })).athletes[0].week;
const sync = async () => (await import('@/lib/plans/match-athlete-activities')).matchAthleteActivities(db.client, RUNNER);
const feed = async () => (await import('@/lib/feed/plan-verdicts')).loadFeedPlanVerdicts(db.client, db.tables.athlete_activities as never, { athleteId: RUNNER, isStaff: false });
const page = async (id: string) => (await (await import('@/app/api/academy/segments/route')).GET(new Request(`http://x/api/academy/segments?verdict=1&athleteId=${RUNNER}&date=${TUE}&activityId=${id}`))).json();
const opened = async (id: string) => (await import('@/lib/plan-execution/resolve')).resolveExecutionVerdict(db.client, id, (await import('@/lib/academy/adherence')).DEFAULT_TOLERANCES, { readOnly: true });
const cards = async () => (await import('@/lib/plan-execution/resolve')).resolveExecutionSummaries(db.client, [MAIN], (await import('@/lib/academy/adherence')).DEFAULT_TOLERANCES);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T09:00:00+02:00') });
  await import('@/app/api/academy/segments/route');
}, 120_000);
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
  db = createMemoryDb({ schema: SCHEMA });
  db.tables.groups.push({ id: GROUP, name: 'קבוצה 1', coach_id: COACH_ID });
  db.tables.athletes.push({ id: RUNNER, coach_id: COACH_ID, name: 'R', group_id: GROUP, status: 'active', approved: true, is_academy: true });
});

describe('which recordings are one workout', () => {
  it('warm-up, main part, cool-down', () => expect(ids(three(), [tempo])).toEqual([WARM, MAIN, COOL]));
  it('an easy run in two', () => expect(ids([run('a', '06:00', 7), run('b', '06:45', 3)], [easy])).toEqual([null, 'a', 'b']));
  it('a run of the plan by time', () =>
    expect(ids([run('a', '06:00', 6), run('b', '06:40', 2)], [w('45 דק׳', [{ order: 1, type: 'active', durationType: 'time', durationValue: 2700 }])])).toEqual([null, 'a', 'b']));
  it('strength on the same day is not a second run', () => expect(ids(three(), [w('אימון כוח', []), tempo])).toEqual([WARM, MAIN, COOL]));
  it('the Strava copy of the main part does not count twice', () =>
    expect(ids([...three(), run('copy', '06:15', 8, 245, { source: 'strava' })], [tempo])).toEqual([WARM, MAIN, COOL]));

  it.each<[string, Run[], ParsedWorkout[], ((id: string) => string | null)?]>([
    ['the club run did the plan, then a second run', [run('a', '06:00', 10), run('b', '07:00', 5)], [easy]],
    ['the second run is long', [run('a', '06:00', 7), run('b', '06:45', 6.5)], [easy]],
    ['together they are over the plan', [run('a', '06:00', 7), run('b', '06:45', 5)], [easy]],
    ['half an hour between them', [run('a', '06:00', 7), run('b', '07:10', 3)], [easy]],
    ['two halves: no main part', [run('a', '06:00', 5), run('b', '06:35', 5)], [easy]],
    ['four recordings in a row', [run('a', '06:00', 1), run('b', '06:08', 1), run('c', '06:16', 6), run('d', '06:55', 1)], [easy]],
    ['two runs in the plan of that day', three(), [tempo, w('ערב', [step('active', 5000)], { distanceMinKm: 5 })]],
    ['also when the second is optional', three(), [tempo, w('ערב', [step('active', 5000)], { distanceMinKm: 5, optional: true })]],
    ['no plan that day', three(), []],
    ['a hard workout with no cool-down in its plan', [run('a', '06:00', 6, 245), run('b', '06:30', 4)], [w('טמפו', [step('interval', 10_000, 240)], { distanceMinKm: 10 })]],
    ['the second was matched to another workout', [run('a', '06:00', 7), run('b', '06:45', 3)], [easy], (id) => (id === 'b' ? 'day-3-part-1-main' : null)],
    ['the second was started from another workout on the watch', [run('a', '06:00', 7), run('b', '06:45', 3, 330, { garmin_workout_id: '77' })], [easy]],
    ['they overlap', [run('a', '06:00', 7), run('b', '06:20', 3)], [easy]],
    ['a ride', [run('a', '06:00', 7), run('b', '06:45', 3, 330, { activity_type: 'cycling' })], [easy]],
  ])('not: %s', (_n, runs, day, tied) => expect(ids(runs, day, tied)).toBeNull());
});

describe('graded together', () => {
  beforeEach(() => { plan(tempo, wednesday); ran(three()); });

  it('off: the main part alone is short, and the matcher takes it for Wednesday', async () => {
    await sync();
    const d = await week();
    expect(d.workouts[0]).toMatchObject({ date: TUE, distance: { status: 'under' } });
    expect(d.workouts[0].actual).not.toHaveProperty('pieces');
    expect((await feed()).get(MAIN)).not.toHaveProperty('togetherKm');
  });

  it('on: the week, the card, the run page and the opened run say one thing', async () => {
    on();
    await sync();
    const d = await week();
    expect(d.completedCount).toBe(1);
    expect(d.workouts[0]).toMatchObject({ completed: true, actual: { id: MAIN, distance: 12_000, pieces: 3 }, distance: { status: 'on_target' } });
    expect(d.workouts[1].completed).toBe(false);
    expect(d.unmatched).toEqual([]);
    const card = await feed();
    expect([...card.keys()]).toEqual([MAIN]);
    expect(card.get(MAIN)).toMatchObject({ togetherKm: 12, score: 100, mainBlock: { plannedKm: 8, ranKm: 8 } });
    const p = await page(MAIN);
    expect(p).toMatchObject({ togetherKm: 12, verdict: { status: 'graded', score: 100, paceScope: { fromM: 0, toM: 8000 } } });
    expect(await opened(MAIN)).toMatchObject({ status: 'graded', score: 100 });
    expect((await cards())[0]).toMatchObject({ status: 'graded', score: 100 });
    expect(d.workouts[0].execution).toMatchObject({ score: 100 });
  });

  it('the warm-up has no grade of its own, as before', async () => {
    on(); await sync();
    expect((await page(WARM)).verdict).toBeNull();
  });

  it('the recordings are stored as they were, and only the main part is matched', async () => {
    on();
    const before = JSON.stringify(db.tables.athlete_activities);
    await sync(); await week(); await feed(); await page(MAIN); await opened(MAIN);
    expect(JSON.stringify(db.tables.athlete_activities)).toBe(before);
    expect(db.tables.activity_plan_matches.map((m) => [m.activity_id, m.workout_key])).toEqual([[MAIN, expect.stringMatching(/^day-2-/)]]);
    expect(db.tables.feed_items ?? []).toEqual([]);
  });

  it('the km of the week are the km of the three', async () => {
    on(); await sync();
    const { computeAthleteWeekHistory } = await import('@/lib/academy/report');
    expect((await computeAthleteWeekHistory({ athleteId: RUNNER, fromWeek: WEEK, toWeek: WEEK }))[0].ranM).toBe(12_000);
  });

  it('turned on that day or later: this run stays as it was', async () => {
    on(`${TUE}T04:00:00Z`);
    await sync();
    expect((await week()).workouts[0].actual).not.toHaveProperty('pieces');
    expect((await page(MAIN))).not.toHaveProperty('togetherKm');
  });

  it("staff said the cool-down was not of the plan: it isn't", async () => {
    on();
    db.tables.activity_plan_matches.push({ id: uid(), activity_id: COOL, athlete_id: RUNNER, weekly_plan_id: PLAN, workout_key: `none:${COOL}`, group_number: 1, match_method: 'manual' });
    await sync();
    expect((await week()).workouts[0].actual).not.toHaveProperty('pieces');
  });
});

/** The coach's own readers: the roster's pace over the main block, and the weeks of the grids. */
describe('the coach sees the same', () => {
  const WEEKS = ['2026-12-06', '2026-12-13', WEEK];
  const day = (i: number) => ['2026-12-08', '2026-12-15', TUE][i];
  /** 5 km at 4:00 to 4:10, then 3 km easy, all in the main part and run as planned: 4:05, then 5:30. */
  const hard = w('5 ק״מ מהיר ו-3 קל', [step('warmup', 2000), step('interval', 5000, 240), step('active', 3000, 325), step('cooldown', 2000)], { distanceMinKm: 12 });
  const laps = [245, 245, 245, 245, 245, 330, 330, 330].map((s) => ({ distance: 1000, duration: s, averagePace: s }));
  const hardTuesdays = () => WEEKS.forEach((week_start_date, i) => {
    db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: RUNNER, week_start_date, status: 'pushed', created_at: '2026-12-01T10:00:00Z', parsed_workouts: normalizeParsedWorkouts({ workouts: [hard] }) });
    ran([run(uid(), '06:00', 2), run(uid(), '06:15', 8, 277, { laps }), run(uid(), '06:55', 2)]
      .map((r) => ({ ...r, start_time: String(r.start_time).replace(TUE, day(i)) })));
  });
  const slowBand = async () => (await (await import('@/lib/coach/roster-server')).computeRoster(db.client, { onlyAthleteId: RUNNER })).runners[0].slowBand;

  it("the roster finds the hard 5 km where they were run: the main part does not start with the plan's warm-up", async () => {
    hardTuesdays();
    const off = await slowBand();
    on('2026-12-01T09:00:00Z');
    const now = await slowBand();
    expect(off).toMatchObject({ ran: 262 });
    expect(now).toBeNull();
  });

  const runsOf = async () => (await (await import('@/lib/coach/graded-weeks-server')).loadGradedWeeks(db.client, { weeks: [WEEK], runsTo: '2026-12-24', scope: null }))[0];
  it.each([['off', false], ['on', true]])('of a run and its Strava copy the grids keep the Garmin one, also when the copy is first (switch %s)', async (_n, isOn) => {
    if (isOn) on();
    plan(easy);
    const [first, second] = [uid(), uid()].sort();
    ran([run(first, '06:00', 9, 345, { source: 'strava' }), run(second, '06:01', 10)]);
    const r = await runsOf();
    expect(r.runs.map((x) => [x.id, x.distance])).toEqual([[second, 10_000]]);
    expect(r.weeks[0].adh.workouts[0]).toMatchObject({ completed: true, actual: { id: second, distance: 10_000 } });
  });
});
