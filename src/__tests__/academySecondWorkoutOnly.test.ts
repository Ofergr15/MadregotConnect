import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import type { ParsedWorkout } from '@/lib/ai/types';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * Two workouts on one day of a trainee's own week and only the second was run: from the start day on the first is
 * missed and the second done, on every screen by the same run. Before it, and while it is not set, nothing changes.
 */

vi.setConfig({ testTimeout: 60_000 });
let from: string | null = null;
vi.mock('@/lib/plans/second-workout-from', () => ({ get SECOND_WORKOUT_FROM() { return from; }, SECOND_WORKOUT_SHOWN_FROM: null }));
const COACH = uid(), RUNNER = uid(), GROUP = uid(), PLAN = uid();
let who: Record<string, unknown>;
const staff = { athleteId: COACH, isStaff: true, isSuperUser: true, email: '', role: 'admin', roles: ['admin'], viewingAsBy: null };
const own = { ...staff, athleteId: RUNNER, isStaff: false, isSuperUser: false, role: 'athlete', roles: ['athlete'] };
const verified = async () => ({ denied: null, caller: who });
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<typeof import('@/lib/auth/self-or-staff')>()), resolveVerifiedCaller: () => verified(), requireStaffCaller: () => verified(), requireCallerForAthlete: () => verified() }));
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<typeof import('@/lib/features/server')>()), isFeatureEnabled: async () => false }));
vi.mock('@/lib/academy/me-reads', async (orig) => ({ ...(await orig<typeof import('@/lib/academy/me-reads')>()), loadTraineeUnread: async () => 0 }));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const WEEK = '2026-12-27', MON = '2026-12-28', TUE = '2026-12-29', WED = '2026-12-30';
const km = (dayOfWeek: number, name: string, n: number, more: object = {}) => ({
  dayOfWeek, name, description: '', ...more,
  steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: n * 1000, targetType: 'pace', targetPaceMinPerKm: 300, targetPaceMaxPerKm: 330 }],
}) as unknown as ParsedWorkout;
const plan = (workouts: ParsedWorkout[], more: object = {}) => db.tables.weekly_plans.push({
  id: PLAN, coach_id: COACH_ID, athlete_id: RUNNER, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-19T10:00:00Z',
  parsed_workouts: normalizeParsedWorkouts({ workouts }), ...more,
});
const run = (date: string, hour: string, metres: number, pace = 315) => {
  const id = uid(), duration = Math.round(metres * pace / 1000);
  db.tables.athlete_activities.push({
    id, athlete_id: RUNNER, start_time: `${date}T${hour}:00Z`, distance: metres, duration, moving_duration: duration, average_pace: pace,
    activity_type: 'running', source: 'garmin', garmin_activity_id: db.tables.athlete_activities.length + 1,
    laps: Array.from({ length: Math.round(metres / 1000) }, () => ({ distance: 1000, duration: pace, averagePace: pace })),
  });
  return id;
};
const key = (i: number) => db.tables.weekly_plans[0].parsed_workouts.workouts[i].workoutKey as string;
const match = (activity: string, i: number) => db.tables.activity_plan_matches.push({
  id: uid(), activity_id: activity, athlete_id: RUNNER, weekly_plan_id: PLAN, workout_key: key(i), group_number: 1, match_method: 'auto', score: 90,
});
const report = async () => (await (await import('@/lib/academy/report')).computeAcademyWeekAdherence({ weekStart: WEEK, onlyAthleteId: RUNNER, keepDetail: true })).athletes[0].week;
const get = async (path: string, mod: Promise<{ GET: (r: Request) => Promise<Response> }>) => {
  const res = await (await mod).GET(new Request(`http://x/api/academy/${path}`, { headers: { authorization: 'Bearer x' } }));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, body: await res.json() as any };
};
const graded = async () => (await (await import('@/lib/coach/graded-weeks-server')).loadGradedWeeks(db.client as never, { weeks: [WEEK], runsTo: WED, scope: null }))[0];
const grid = async () => (await (await import('@/lib/coach/team-grid')).computeTeamGrid(db.client as never, { scope: null })).packs[0].runners[0];
const roster = async () => (await (await import('@/lib/coach/roster-server')).computeRoster(db.client as never, {} as never)).runners.find((r) => r.id === RUNNER)!;
const board = () => get(`week-board?athleteId=${RUNNER}&weekStart=${WEEK}`, import('@/app/api/academy/week-board/route'));
const me = () => get(`me?athleteId=${RUNNER}&weekStart=${WEEK}`, import('@/app/api/academy/me/route'));
const day = (more = '') => get(`workout?athleteId=${RUNNER}&date=${TUE}${more}`, import('@/app/api/academy/workout/route'));
/** Monday easy 5 km (run), Tuesday 10 km and a second workout of 6 km. */
const twoOnTuesday = (second: object = {}, first: object = {}) => plan([km(1, 'easy', 5), km(2, 'long one', 10, first), km(2, 'short one', 6, second)]);
/** …of which only the second was run. */
const onlySecond = () => { twoOnTuesday(); match(run(MON, '06:00', 5000), 0); const b = run(TUE, '18:00', 6000); match(b, 2); return b; };
const home = async () => {
  vi.setSystemTime(new Date(`${TUE}T19:00:00+02:00`));
  const { body } = await get(`today?athleteId=${RUNNER}`, import('@/app/api/academy/today/route'));
  vi.setSystemTime(new Date(`${WED}T09:00:00+02:00`));
  return body;
};
/** Every answer that holds a number of this week. */
const everything = async () => {
  const { buildWeeklyReport, mailParams } = await import('@/lib/academy/weekly-report');
  return {
    report: await report(), graded: await graded(), grid: await grid(), roster: await roster(), board: (await board()).body, me: (await me()).body, first: (await day()).body,
    queue: (await get(`queue?weekStart=${WEEK}`, import('@/app/api/academy/queue/route'))).body,
    coachToday: (await get('coach-today', import('@/app/api/academy/coach-today/route'))).body,
    members: (await get(`members?weekStart=${WEEK}`, import('@/app/api/academy/members/route'))).body,
    home: await home(),
    mail: mailParams(await buildWeeklyReport(WEEK)), preview: (await import('@/lib/academy/report-preview')).reportRows({ athletes: [{ athleteId: RUNNER, name: 'R', week: await report() }] as never }),
  };
};

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${WED}T09:00:00+02:00`) });
  await import('@/lib/academy/report');
}, 120_000);
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
  from = WEEK;
  who = staff;
  db = createMemoryDb({ schema: SCHEMA });
  db.tables.groups.push({ id: GROUP, name: 'קבוצה 1', coach_id: COACH_ID });
  db.tables.athletes.push({ id: RUNNER, coach_id: COACH_ID, name: 'R', group_id: GROUP, status: 'active', approved: true, is_academy: true });
});

describe('the start day', () => {
  it('ships not set', async () => {
    expect((await vi.importActual<typeof import('@/lib/plans/second-workout-from')>('@/lib/plans/second-workout-from')).SECOND_WORKOUT_FROM).toBeNull();
  });

  it('not set, or later than the day: every answer is the one of today, with no new field', async () => {
    onlySecond();
    from = null;
    const off = await everything();
    expect(off.report).toMatchObject({ plannedCount: 2, completedCount: 2 });
    expect(off.report.workouts[1]).toMatchObject({ name: 'long one', completed: true });
    expect(off.home.card).toMatchObject({ distanceM: 10000, done: true });
    expect(off.first.sheet.name).toBe('long one');
    expect(off.first.sheet.status.kind).not.toBe('missed');
    expect(JSON.stringify(off)).not.toMatch(/"(sameDay|all|others|notJudged)":/);
    from = WED;
    expect(await everything()).toEqual(off);
  });

  it('goes by the day, not by the week: Tuesday stays, Thursday is new', async () => {
    plan([km(2, 'a', 10), km(2, 'b', 6), km(4, 'c', 10), km(4, 'd', 6)]);
    match(run(TUE, '18:00', 6000), 1); match(run('2026-12-31', '18:00', 6000), 3);
    from = WED;
    const w = await report();
    expect(w.workouts.map((x) => [x.name, x.completed])).toEqual([['a', true], ['d', true]]);
    expect(w.sameDay?.map((x) => [x.name, x.completed, x.notJudged])).toEqual([['c', false, undefined]]);
  });

  it("the club's week stays as it was", async () => {
    onlySecond();
    db.tables.weekly_plans[0].athlete_id = null;
    const w = await report();
    expect(w).toMatchObject({ plannedCount: 2, completedCount: 2 });
    expect(w).not.toHaveProperty('sameDay');
    expect(await graded()).not.toHaveProperty('weeks.0.others');
  });
});

describe('only the second was run', () => {
  it('the first is missed and the second done; the row of the date is the second', async () => {
    const b = onlySecond();
    const w = await report();
    expect(w.workouts[1]).toMatchObject({ date: TUE, name: 'short one', completed: true, actual: { id: b } });
    expect([w.plannedCount, w.completedCount]).toEqual([2, 2]);
    expect(w.sameDay).toEqual([expect.objectContaining({ date: TUE, name: 'long one', completed: false, actual: null })]);
    expect(w.sameDay![0].notJudged).toBeUndefined();
    expect(w.all).toMatchObject({ plannedCount: 3, completedCount: 2, notJudgedCount: 0 });
  });

  it('one run and one accuracy on the run page, the week, the grid and the roster', async () => {
    const b = onlySecond();
    const segments = await get(`segments?activityId=${b}&athleteId=${RUNNER}&verdict=1`, import('@/app/api/academy/segments/route'));
    const w = await report();
    expect(segments.status).toBe(200);
    expect(segments.body.verdict.score).toBe(w.workouts[1].execution!.score);
    expect(segments.body.verdict.workoutName).toBe('short one');
    expect((await graded()).weeks[0].adh.workouts[1]).toMatchObject({ name: 'short one', actual: { id: b } });
    const g = await grid();
    expect(g.cells.find((c) => c.date === TUE)).toMatchObject({ name: 'short one', color: 'green', doneKm: 6, sameDay: [{ name: 'long one', color: 'red', doneKm: null }] });
    expect(g.past).toMatchObject({ green: 2, red: 1 });
    const r = await roster();
    expect(r.weekExec).toMatchObject({ done: 2, of: 3 });
    expect(r.accuracy.at(-1)).toMatchObject({ done: 2, of: 3 });
    expect(r.missedRun).toBe(0);
  });

  it("the coach's week and the trainee's: one row a date with its totals, the other under it, all beside", async () => {
    const b = onlySecond();
    const { body } = await board();
    expect(body.workouts).toHaveLength(2);
    expect(body.workouts[1]).toMatchObject({ activityId: b, compliance: { color: 'green' }, sameDay: [{ workoutKey: key(1), compliance: { color: 'red' }, activityId: null }] });
    expect(body.unplanned).toEqual([]);
    expect(body.totals).toMatchObject({ plannedCount: 2, doneCount: 2, plannedKm: 11, all: { plannedCount: 3, doneCount: 2, plannedKm: 21, doneKm: 11 } });
    who = own;
    const mine = (await me()).body;
    expect(mine.week).toMatchObject({ plannedCount: 2, completedCount: 2, all: { plannedCount: 3, completedCount: 2, plannedKm: 21 } });
    expect(mine.week.workouts[1]).toMatchObject({ status: { kind: 'done' }, sameDay: [{ workoutKey: key(1), status: { kind: 'missed' } }] });
    expect(mine.journey).toMatchObject({ planPct: 100, all: { planPct: 67 } });
  });

  it('the feedback list names the missed one; the members list and the mail count it', async () => {
    onlySecond();
    const all = await everything();
    expect(all.queue.rows[0]).toMatchObject({ plannedCount: 2, completedCount: 2, missedCount: 0, all: { plannedCount: 3, completedCount: 2, missedCount: 1 } });
    expect(all.members.members.find((m: { athleteId: string }) => m.athleteId === RUNNER)).toMatchObject({ plannedCount: 2, completedCount: 2, all: { plannedCount: 3, completedCount: 2 } });
    expect(all.mail.rows[0]).toMatchObject({ plannedCount: 3, completedCount: 2 });
    const { completedCount, plannedCount, completionRate, avgScore } = all.mail.rows[0];
    expect(all.preview).toEqual([{ name: 'R', completedCount, plannedCount, completionRate, avgScore }]);
    const { loadWeekCounts } = await import('@/lib/academy/readiness-server');
    expect((await loadWeekCounts([RUNNER], WED))[RUNNER]).toEqual({ done: 2, planned: 3 });
    who = staff;
    const trends = await get(`trends?athleteId=${RUNNER}&weeks=4`, import('@/app/api/academy/trends/route'));
    expect(trends.status).toBe(200);
    expect(trends.body.weeks.find((w: { weekStart: string }) => w.weekStart === WEEK).completionRate).toBeCloseTo(2 / 3);
  });

  it('each opens its own sheet, and says there is another', async () => {
    onlySecond();
    const plain = await day(), first = await day(`&workoutKey=${encodeURIComponent(key(1))}`), second = await day(`&workoutKey=${encodeURIComponent(key(2))}`);
    expect(plain.body.sheet).toMatchObject({ name: 'short one' });
    expect(plain.body.sameDay).toEqual([{ workoutKey: key(1), name: 'long one' }]);
    expect(first.body.sheet).toMatchObject({ name: 'long one', status: { kind: 'missed' } });
    expect(first.body).not.toHaveProperty('notJudged');
    expect(first.body.sameDay).toEqual([{ workoutKey: key(2), name: 'short one' }]);
    expect(second.body.sheet.name).toBe('short one');
  });

  it('the home card of the day', async () => {
    onlySecond();
    who = own;
    const body = await home();
    expect(body.card).toMatchObject({ distanceM: 6000, done: true, sameDay: [{ distanceM: 10000, done: false, workoutKey: key(1) }] });
  });
});

describe('the day after', () => {
  it('yesterday is named by the workout that was run, with no run today', async () => {
    const trainee = await import('@/lib/academy/trainee-today');
    const seen = vi.spyOn(trainee, 'buildTraineeToday');
    const title = async () => {
      await get(`today?athleteId=${RUNNER}`, import('@/app/api/academy/today/route'));
      return seen.mock.calls.at(-1)![0].yesterdayTitle;
    };
    onlySecond();
    who = own;
    from = null;
    const first = await title();
    expect(first).toContain('10');
    from = WEEK;
    expect(await title()).toContain('6');
    // With no stored match nobody knows: the first, as before.
    db.tables.activity_plan_matches.length = 0;
    expect(await title()).toBe(first);
    seen.mockRestore();
  });
});

describe('when it cannot be told', () => {
  it('no stored match: neither of the two is done or missed, in every answer', async () => {
    twoOnTuesday();
    run(MON, '06:00', 5000); const b = run(TUE, '18:00', 6000);
    const w = await report();
    expect(w.workouts[1]).toMatchObject({ name: 'long one', completed: false, actual: null, notJudged: true });
    expect(w.unmatched!.map((r) => r.id)).toEqual([b]);
    expect(w.sameDay).toEqual([expect.objectContaining({ name: 'short one', completed: false, notJudged: true })]);
    expect(w).toMatchObject({ plannedCount: 1, completedCount: 1 });
    expect(w.all).toMatchObject({ plannedCount: 1, completedCount: 1, notJudgedCount: 2 });
    const g = await grid();
    expect(g.past).toMatchObject({ red: 0, grey: 0 });
    expect(g.cells.find((c) => c.date === TUE)).toMatchObject({ color: 'grey', notJudged: true, doneKm: null, sameDay: [{ notJudged: true }] });
    expect((await roster()).weekExec).toMatchObject({ done: 1, of: 1 });
    const row = (await board()).body.workouts.find((x: { date: string }) => x.date === TUE);
    expect(row).toMatchObject({ notJudged: true, compliance: { color: 'grey' }, activityId: null });
    const mine = (await me()).body.week.workouts.find((x: { date: string }) => x.date === TUE);
    expect(mine).toMatchObject({ notJudged: true, status: { kind: 'upcoming' } });
    expect((await day()).body).toMatchObject({ notJudged: true, sheet: { status: { kind: 'upcoming' } } });
    const asked = (await get(`queue?weekStart=${WEEK}`, import('@/app/api/academy/queue/route'))).body;
    expect(JSON.stringify(asked)).not.toContain('"missedCount":1');
  });

  it('another run that day may be the first one: not known, and never the run of the second', async () => {
    twoOnTuesday();
    run(TUE, '06:00', 5000); const b = run(TUE, '18:00', 10000);
    match(b, 2);
    const w = await report();
    expect(w.workouts[1]).toMatchObject({ name: 'long one', actual: null, notJudged: true });
    expect(w.sameDay).toEqual([expect.objectContaining({ name: 'short one', completed: true, actual: expect.objectContaining({ id: b }) })]);
  });

  it.each([['distance', 15500, 315], ['time', 6500, 760]])('a run that by its %s may be both: the first is not called missed', async (_n, metres, pace) => {
    twoOnTuesday();
    match(run(TUE, '06:00', metres, pace), 2);
    const w = await report();
    expect(w.workouts[1]).toMatchObject({ name: 'short one', completed: true });
    expect(w.sameDay![0]).toMatchObject({ name: 'long one', notJudged: true });
    expect((await day(`&workoutKey=${encodeURIComponent(key(1))}`)).body).toMatchObject({ notJudged: true });
  });

  it('strength work first, or an optional second: the day of today', async () => {
    twoOnTuesday({}, { name: 'אימון כוח' });
    match(run(TUE, '18:00', 6000), 2);
    expect(await report()).not.toHaveProperty('sameDay');
    db.tables.weekly_plans.length = 0; db.tables.activity_plan_matches.length = 0;
    twoOnTuesday({ optional: true });
    match(db.tables.athlete_activities[0].id, 2);
    const w = await report();
    expect(w).not.toHaveProperty('sameDay');
    expect(w.workouts[1]).toMatchObject({ name: 'long one', completed: true });
  });

  it('one practice saved in parts is one workout', async () => {
    plan([km(2, 'warm', 2, { partKind: 'warmup' }), km(2, 'main', 8, { partKind: 'main' }), km(2, 'cool', 2, { partKind: 'cooldown' })]);
    match(run(TUE, '06:00', 8000), 1);
    expect(await report()).not.toHaveProperty('sameDay');
  });
});

describe('the other days of two workouts', () => {
  it('only the first was run: the second is missed', async () => {
    twoOnTuesday();
    match(run(TUE, '06:00', 10000), 1);
    const w = await report();
    expect(w.workouts[1]).toMatchObject({ name: 'long one', completed: true });
    expect(w.sameDay![0]).toMatchObject({ name: 'short one', completed: false });
    expect(w.sameDay![0].notJudged).toBeUndefined();
  });

  it('both were run, each by its own; neither was: both missed', async () => {
    twoOnTuesday();
    expect((await report()).all).toMatchObject({ plannedCount: 3, completedCount: 0 });
    const a = run(TUE, '06:00', 10000), b = run(TUE, '18:00', 6000);
    match(a, 1); match(b, 2);
    const w = await report();
    expect([w.workouts[1].actual?.id, w.sameDay![0].actual?.id]).toEqual([a, b]);
    expect((await board()).body.unplanned).toEqual([expect.objectContaining({ activityId: b, sameDay: true })]);
  });
});

describe('the month, the week view, the dashboard and the coach tools', () => {
  const month = async () => (await get(`month?athleteId=${RUNNER}&month=2026-12`, import('@/app/api/academy/month/route'))).body;
  const view = async () => (await get(`week-view?athleteId=${RUNNER}&weekStart=${WEEK}`, import('@/app/api/academy/week-view/route'))).body;
  const evidence = async () => (await (await import('@/lib/academy/coach-tools-server')).loadEvidence(db.client as never, [RUNNER], { [RUNNER]: 252 }, WED))[RUNNER];
  const hard = { steps: [{ order: 1, type: 'repeat', repeatCount: 6, durationType: 'open', targetType: 'open', repeatSteps: [
    { order: 1, type: 'active', durationType: 'distance', durationValue: 1000, targetType: 'pace', targetPaceMinPerKm: 240, targetPaceMaxPerKm: 245 },
    { order: 2, type: 'recovery', durationType: 'time', durationValue: 90, targetType: 'open' }] }] };

  it('the month: the other workout under its day, one more in the counts, no km twice', async () => {
    onlySecond();
    const { days, summary } = await month();
    expect(days.find((d: { date: string }) => d.date === TUE)).toEqual({ date: TUE, color: 'green', race: false, today: false, sameDay: [{ name: 'long one', color: 'red' }] });
    expect(days.filter((d: object) => 'sameDay' in d)).toHaveLength(1);
    expect(summary).toMatchObject({ done: 2, planned: 3, missed: 1, onPlan: 2, km: 11 });
  });

  it('both were run: both are done, and the km are the same runs', async () => {
    twoOnTuesday(); match(run(TUE, '06:00', 10000), 1); const b = run(TUE, '18:00', 6000); match(b, 2);
    expect((await month()).summary).toMatchObject({ done: 2, planned: 3, missed: 1, km: 16 });
    const v = await view();
    expect(v).toMatchObject({ plannedCount: 2, completedCount: 1, all: { plannedCount: 3, completedCount: 2 } });
    expect(v.days[2].sessions).toHaveLength(1);
    expect(v.days[2]).toMatchObject({ plannedM: { min: 16000, max: 16000 }, ranM: 16000, sameDay: [{ name: 'short one', workoutKey: key(2), activityId: b, ranM: 6000 }], otherRuns: [{ id: b, sameDay: true }] });
  });

  it('a run that may have been both: grey, and in no count', async () => {
    twoOnTuesday(); match(run(TUE, '06:00', 15800), 1);
    const { days, summary } = await month();
    expect(days.find((d: { date: string }) => d.date === TUE).sameDay).toEqual([{ name: 'short one', color: 'grey', notJudged: true }]);
    expect(summary).toMatchObject({ planned: 2, missed: 1 });
    expect((await view()).days[2].sameDay[0]).toMatchObject({ completed: false, notJudged: true });
    expect((await evidence()).weeks[0].sessions).toHaveLength(2);
  });

  it('week against plan, the coach tools and the dashboard know the missed one', async () => {
    plan([km(1, 'easy', 5), km(2, 'intervals', 10, hard), km(2, 'short one', 6)]); match(run(TUE, '18:00', 6000), 2);
    const { body } = await get(`week-vs-plan?athleteId=${RUNNER}&weekStart=${WEEK}`, import('@/app/api/academy/week-vs-plan/route'));
    expect(body).toMatchObject({ plannedCount: 2, all: { plannedCount: 3, completedCount: 1 } });
    expect(body.rows[1]).toMatchObject({ name: 'short one', sameDay: [{ name: 'intervals', workoutKey: key(1), completed: false }] });
    expect((await evidence()).weeks[0].sessions.map((s) => [s.date, s.color])).toEqual([[MON, 'red'], [TUE, 'green'], [TUE, 'red']]);
    const { trainees } = (await get('coach-dashboard', import('@/app/api/academy/coach-dashboard/route'))).body;
    expect(trainees[0].thisWeek).toMatchObject({ plannedCount: 3, completedCount: 1, qualityPlanned: 1, qualityMissed: 1 });
    expect(trainees[0].flags).toEqual([expect.objectContaining({ name: 'intervals', date: TUE })]);
  });

  it('missed in a row goes by the day: a day with one of the two done was not missed', async () => {
    onlySecond();
    db.tables.athletes[0].has_garmin = true; db.tables.athletes[0].garmin_last_sync_at = '2027-01-02T08:00:00Z';
    const { loadMissedStreaks } = await import('@/lib/academy/missed-streak-server');
    expect(await loadMissedStreaks(db.client as never, [RUNNER], '2027-01-02', 1)).toEqual({ people: [], noData: [] });
  });

  it('the week builder says that all are counted, only for a week that is counted from its first day', async () => {
    twoOnTuesday();
    const { GET } = await import('@/app/api/plan-builder/weeks/[week]/route');
    const says = async (q: string) => (await (await GET(new Request(`http://x/api/plan-builder/weeks/${WEEK}${q}`) as never, { params: Promise.resolve({ week: WEEK }) })).json()).countsAllSessions;
    expect(await says(`?athleteId=${RUNNER}`)).toBe(true);
    expect(await says('')).toBeUndefined();
    from = MON;
    expect(await says(`?athleteId=${RUNNER}`)).toBeUndefined();
  });

  it('row 110: the missed second is the one named, until somebody on the staff wrote about it', async () => {
    const { buildQueue } = await import('@/lib/academy/queue');
    twoOnTuesday(); match(run(MON, '06:00', 5000), 0); match(run(TUE, '06:00', 10000), 1);
    const week = await report();
    const q = (staffWroteOn?: Map<string, string>) => buildQueue({ weekStart: WEEK, weekEnd: '2027-01-02', athletes: [{ athleteId: RUNNER, name: 'R', week }] } as never, new Set(), { today: WED, staffWroteOn }).rows[0];
    expect(q()).toMatchObject({ reason: 'missed', missedCount: 0, all: { missedCount: 1 }, headline: { name: 'short one', workoutKey: key(2), completed: false } });
    const wrote = q(new Map([[RUNNER, WED]]));
    expect(wrote.reason).not.toBe('missed');
    expect(wrote.all?.missedCount).toBe(0);
    expect(wrote.workouts[1].sameDay?.[0].messaged).toBe(true);
  });
});
