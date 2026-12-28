import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { withTextMark } from '@/lib/garmin/watch-text';
import type { ParsedWorkout } from '@/lib/ai/types';
import { failingReads } from './helpers/failing-reads';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * The second workout of a day, shown and not counted (SECOND_WORKOUT_SHOWN_FROM): it is listed beside the first with its
 * own run, and without the new fields every answer is, to the letter, the one of the days before. Synthetic data only.
 */

vi.setConfig({ testTimeout: 60_000 });
let shown: string | null = null;
let from: string | null = null;
vi.mock('@/lib/plans/second-workout-from', () => ({ get SECOND_WORKOUT_FROM() { return from; }, get SECOND_WORKOUT_SHOWN_FROM() { return shown; } }));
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
const run = (date: string, hour: string, metres: number, pace = 315) => { // hour: UTC
  const id = uid(), duration = Math.round(metres * pace / 1000);
  db.tables.athlete_activities.push({
    id, athlete_id: RUNNER, start_time: `${date}T${hour}:00Z`, distance: metres, duration, moving_duration: duration, average_pace: pace,
    activity_type: 'running', source: 'garmin', garmin_activity_id: db.tables.athlete_activities.length + 1,
    laps: Array.from({ length: Math.round(metres / 1000) }, () => ({ distance: 1000, duration: pace, averagePace: pace })),
  });
  return id;
};
const key = (i: number) => db.tables.weekly_plans[0].parsed_workouts.workouts[i].workoutKey as string;
const match = (activity: string, i: number, method = 'auto') => db.tables.activity_plan_matches.push({
  id: uid(), activity_id: activity, athlete_id: RUNNER, weekly_plan_id: PLAN, workout_key: key(i), group_number: 1, match_method: method, score: 90,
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
const home = async () => {
  vi.setSystemTime(new Date(`${TUE}T19:00:00+02:00`));
  const { body } = await get(`today?athleteId=${RUNNER}`, import('@/app/api/academy/today/route'));
  vi.setSystemTime(new Date(`${WED}T09:00:00+02:00`));
  return body;
};
const month = () => get(`month?athleteId=${RUNNER}&month=2026-12`, import('@/app/api/academy/month/route'));
const adherence = () => get(`adherence?athleteId=${RUNNER}&weekStart=${WEEK}`, import('@/app/api/academy/adherence/route'));
const coachToday = () => get('coach-today', import('@/app/api/academy/coach-today/route'));
/** Every answer that holds a workout or a number of this week. */
const everything = async () => {
  const { buildWeeklyReport, mailParams } = await import('@/lib/academy/weekly-report');
  const out: Record<string, unknown> = {
    week: await report(), history: await (await import('@/lib/academy/report')).computeAthleteWeekHistory({ athleteId: RUNNER, fromWeek: WEEK, toWeek: WEEK }),
    graded: await graded(), grid: await grid(), roster: await roster(), home: await home(),
    runnerMonth: await (await import('@/lib/coach/runner-month')).computeRunnerMonth(db.client as never, { athleteId: RUNNER, month: '2026-12', scope: null }),
    counts: await (await import('@/lib/academy/readiness-server')).loadWeekCounts([RUNNER], WED),
    evidence: await (await import('@/lib/academy/coach-tools-server')).loadEvidence(db.client as never, [RUNNER], { [RUNNER]: 252 }, WED),
    mail: mailParams(await buildWeeklyReport(WEEK)), weekly: await buildWeeklyReport(WEEK),
  };
  const answers = {
    board: await board(), me: await me(), sheet: await day(), month: await month(), adherence: await adherence(), coachToday: await coachToday(),
    queue: await get(`queue?weekStart=${WEEK}`, import('@/app/api/academy/queue/route')),
    weekView: await get(`week-view?athleteId=${RUNNER}&weekStart=${WEEK}`, import('@/app/api/academy/week-view/route')),
    weekVsPlan: await get(`week-vs-plan?athleteId=${RUNNER}&weekStart=${WEEK}`, import('@/app/api/academy/week-vs-plan/route')),
    dashboard: await get('coach-dashboard', import('@/app/api/academy/coach-dashboard/route')),
    members: await get(`members?weekStart=${WEEK}`, import('@/app/api/academy/members/route')),
    trends: await get(`trends?athleteId=${RUNNER}&weeks=4`, import('@/app/api/academy/trends/route')),
    preview: await get(`report-preview?weekStart=${WEEK}`, import('@/app/api/academy/report-preview/route')),
  };
  for (const [name, a] of Object.entries(answers)) { expect([name, a.status]).toEqual([name, 200]); out[name] = a.body; }
  return JSON.parse(JSON.stringify(out));
};
/** The answers without the new field, wherever it stands. */
const without = (x: unknown): unknown => (Array.isArray(x) ? x.map(without)
  : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).filter(([k]) => k !== 'sameDay').map(([k, v]) => [k, without(v)])) : x);
const second = async () => ({
  week: (await adherence()).body.athletes[0].week.sameDay, board: (await board()).body.workouts.find((w: { date: string }) => w.date === TUE).sameDay,
  me: (await me()).body.week.workouts.find((w: { date: string }) => w.date === TUE).sameDay,
  sheet: (await day(`&workoutKey=${encodeURIComponent(key(2))}`)).body,
});

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${WED}T09:00:00+02:00`) });
  await import('@/lib/academy/report');
}, 120_000);
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
  shown = WEEK;
  from = null;
  who = staff;
  db = createMemoryDb({ schema: SCHEMA });
  db.tables.groups.push({ id: GROUP, name: 'קבוצה 1', coach_id: COACH_ID });
  db.tables.athletes.push({ id: RUNNER, coach_id: COACH_ID, name: 'R', group_id: GROUP, status: 'active', approved: true, is_academy: true, garmin_auth: 'x' });
});

const CASES: Record<string, () => void> = {
  'only the second was run': () => { twoOnTuesday(); match(run(MON, '06:00', 5000), 0); match(run(TUE, '16:00', 6000), 2); },
  'only the first was run': () => { twoOnTuesday(); match(run(TUE, '04:00', 10000), 1); },
  'each has its run': () => { twoOnTuesday(); match(run(TUE, '04:00', 10000), 1); match(run(TUE, '16:00', 6000), 2); },
  'a run nobody matched': () => { twoOnTuesday(); run(TUE, '16:00', 6000); },
  'nothing was run': () => { twoOnTuesday(); match(run(MON, '06:00', 5000), 0); },
  'nothing is connected': () => { twoOnTuesday(); db.tables.athletes[0].garmin_auth = null; },
  'one run in pieces': () => { twoOnTuesday(); run(TUE, '04:00', 2000); match(run(TUE, '04:12', 6000), 2); run(TUE, '04:45', 2000); },
  'strength is the second': () => { twoOnTuesday({ name: 'אימון כוח' }); match(run(TUE, '04:00', 10000), 1); },
  'strength is the first': () => { twoOnTuesday({}, { name: 'אימון כוח' }); match(run(TUE, '16:00', 6000), 2); },
  'an optional second': () => { twoOnTuesday({ optional: true }); match(run(TUE, '16:00', 6000), 2); },
  'a second still ahead': () => { plan([km(2, 'a', 10), km(3, 'b', 8), km(3, 'c', 5), km(5, 'd', 8), km(5, 'e', 5)]); },
};

describe('the gate: without the new field nothing moves', () => {
  it.each(Object.keys(CASES))('%s', async (name) => {
    CASES[name]();
    shown = null;
    const off = await everything();
    expect(JSON.stringify(off.runnerMonth)).toContain(TUE);
    expect(JSON.stringify(off)).not.toMatch(/"(sameDay|all|others|notJudged)":/);
    shown = WEEK;
    const on = await everything();
    expect(without(on)).toEqual(off);
    expect(JSON.stringify(on)).not.toMatch(/"(all|others)":/);
    for (const it of ['me', 'board', 'adherence', 'month', 'weekView', 'weekVsPlan']) expect(JSON.stringify(on[it]), it).toContain('"sameDay":[');
    // Whoever counts is not told.
    for (const it of ['week', 'history', 'graded', 'grid', 'roster', 'runnerMonth', 'counts', 'mail', 'weekly', 'dashboard', 'evidence', 'queue', 'members', 'trends', 'preview']) expect(JSON.stringify(on[it]), it).not.toContain('sameDay');
  });

  it('a day before the start day, and the club\'s week: no field at all', async () => {
    CASES['each has its run']();
    shown = WED;
    expect(JSON.stringify(await everything())).not.toContain('sameDay');
    shown = WEEK;
    db.tables.weekly_plans[0].athlete_id = null;
    expect(JSON.stringify(await everything())).not.toContain('sameDay');
  });
});

describe('what is said of the second one', () => {
  const said = async () => {
    const s = await second();
    expect(s.board).toHaveLength(1);
    expect(s.me).toHaveLength(1);
    expect(s.week).toHaveLength(1);
    // The sheet, the lists and the coach's table agree.
    expect([!!s.week[0].notJudged, !!s.me[0].notJudged, !!s.sheet.notJudged]).toEqual(Array(3).fill(!!s.board[0].notJudged));
    expect([s.board[0].activityId, s.sheet.sheet.activityId]).toEqual(Array(2).fill(s.week[0].actual?.id ?? null));
    return s.board[0].notJudged ? 'not known' : s.me[0].status.kind;
  };
  it.each([['only the second was run', 'done'], ['only the first was run', 'missed'], ['each has its run', 'done'], ['a run nobody matched', 'not known'], ['nothing was run', 'missed'], ['one run in pieces', 'not known']])('%s: %s', async (name, word) => {
    CASES[name]();
    expect(await said()).toBe(word);
  });

  it('pieces of the evening run after a morning run of the first: done', async () => {
    twoOnTuesday();
    match(run(TUE, '04:00', 10000), 1);
    run(TUE, '16:00', 2000); match(run(TUE, '16:12', 6000), 2);
    expect(await said()).toBe('done');
  });

  it.each(['manual', 'garmin_workout'])('pieces, but the match is certain (%s): done', async (method) => {
    twoOnTuesday();
    run(TUE, '04:00', 2000); match(run(TUE, '04:12', 6000), 2, method);
    expect(await said()).toBe('done');
  });

  it('two runs an hour apart are not pieces', async () => {
    twoOnTuesday();
    run(TUE, '04:00', 2000); match(run(TUE, '05:15', 6000), 2);
    expect(await said()).toBe('done');
  });

  it('nothing connected and nothing logged: no data, not missed', async () => {
    CASES['nothing is connected']();
    const s = await second();
    expect(s.me[0]).toMatchObject({ status: { kind: 'upcoming' }, noData: true, excuse: 'noData' });
    expect(s.board[0]).toMatchObject({ excuse: 'noData' });
    expect(s.sheet.sheet).toMatchObject({ status: { kind: 'upcoming' }, noData: true });
  });
});

describe('the card of the day', () => {
  const titles = (c: { title: string; distanceM: number; sameDay?: Array<{ distanceM: number }> }) => [c.distanceM, ...(c.sameDay ?? []).map((x) => x.distanceM)];
  it('has each workout once, as the week has', async () => {
    CASES['only the second was run']();
    who = own;
    const { card } = await home();
    expect(titles(card)).toEqual([10000, 6000]);
    expect(card).toMatchObject({ done: true, sameDay: [{ workoutKey: key(2), done: true }] });
    const row = (await board()).body.workouts.find((w: { date: string }) => w.date === TUE);
    expect([row.plannedM, ...row.sameDay.map((x: { plannedM: number }) => x.plannedM)]).toEqual([10000, 6000]);
  });

  it('the day\'s main workout is not its first: still each once, on the card and in the week', async () => {
    twoOnTuesday({}, { optional: true });
    who = own;
    const { card } = await home();
    expect(titles(card).sort()).toEqual([10000, 6000]);
    const row = (await board()).body.workouts.find((w: { date: string }) => w.date === TUE);
    expect([row.plannedM, ...row.sameDay.map((x: { plannedM: number }) => x.plannedM)].sort()).toEqual([10000, 6000]);
  });

  it('a piece of the first one is not the second one done', async () => {
    CASES['one run in pieces']();
    who = own;
    expect((await home()).card.sameDay).toMatchObject([{ done: false }]);
  });

  it('the matches not read: the card of the days before, not an error', async () => {
    CASES['only the second was run']();
    who = own;
    shown = null;
    const before = await home();
    shown = WEEK;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = db.client;
    db.client = failingReads(client, (t) => t === 'activity_plan_matches') as never;
    expect(await home()).toEqual(before);
    db.client = client;
  });
});

it("the coach's today lists it, and its week keeps its km", async () => {
  CASES['only the first was run']();
  vi.setSystemTime(new Date(`${TUE}T12:00:00+02:00`));
  const [t] = (await coachToday()).body.trainees;
  vi.setSystemTime(new Date(`${WED}T09:00:00+02:00`));
  expect(t.today).toMatchObject({ name: 'long one', state: 'done', sameDay: [{ name: 'short one', state: 'notyet', workoutKey: key(2) }] });
  expect(t.weekKm).not.toHaveProperty('all');
});

it('the month and the week lists show it, and the plan of its day stays as it was', async () => {
  CASES['each has its run']();
  const { days, summary } = (await month()).body;
  expect(days.find((d: { date: string }) => d.date === TUE)).toMatchObject({ color: 'green', sameDay: [{ name: 'short one', color: 'green' }] });
  expect(summary).toMatchObject({ done: 1, planned: 2 });
  const view = (await get(`week-view?athleteId=${RUNNER}&weekStart=${WEEK}`, import('@/app/api/academy/week-view/route'))).body;
  expect(view.days[2]).toMatchObject({ plannedM: { min: 10000, max: 10000 }, sameDay: [{ name: 'short one', workoutKey: key(2), ranM: 6000 }] });
  const rows = (await get(`week-vs-plan?athleteId=${RUNNER}&weekStart=${WEEK}`, import('@/app/api/academy/week-vs-plan/route'))).body.rows;
  expect(rows[1]).toMatchObject({ name: 'long one', sameDay: [{ name: 'short one', completed: true }] });
});

it('a counted day after shown ones: only the counted one is in `all`', async () => {
  plan([km(2, 'a', 10), km(2, 'b', 6), km(3, 'c', 10), km(3, 'd', 6)]);
  from = WED;
  const { body } = await board();
  expect(body.workouts.map((w: { sameDay?: unknown[] }) => w.sameDay?.length)).toEqual([1, 1]);
  expect(body.totals).toMatchObject({ plannedKm: 20, all: { plannedKm: 26 } });
  who = own;
  expect((await me()).body.week.all).toMatchObject({ plannedCount: 3, plannedKm: 26 });
});

describe('each workout of a day on the watch by its own send: the board and the home say the same', () => {
  const CLUB = uid();
  const THU = '2026-12-31';
  /** The club's week has the same keys: what is left of its send says nothing about the trainee's own week. */
  const club = () => db.tables.weekly_plans.push({ ...db.tables.weekly_plans[0], id: CLUB, athlete_id: null, created_at: '2026-12-18T10:00:00Z' });
  const sent = (i: number, plan_id = PLAN, workout_date = TUE) => db.tables.workout_deliveries.push({
    id: uid(), athlete_id: RUNNER, plan_id, workout_date, workout_key: key(i), status: 'success', created_at: '2026-12-26T10:00:00Z', garmin_workout_id: uid(),
    workout_data: withTextMark(convertToGarminWorkout(db.tables.weekly_plans[0].parsed_workouts.workouts[i], {}, { paceTarget: true, note: true })),
  });
  /** [the day's first workout, the others], on the board and on the home, in the morning of that day. */
  const onWatch = async () => {
    vi.setSystemTime(new Date(`${TUE}T08:00:00+02:00`));
    const row = (await board()).body.workouts.find((w: { date: string }) => w.date === TUE);
    who = own;
    const { card } = await home();
    who = staff;
    const said = (x: { onWatch: boolean; sameDay?: Array<{ onWatch: boolean }> }) => [x.onWatch, ...(x.sameDay ?? []).map((o) => o.onWatch)];
    expect(said(card)).toEqual(said(row));
    return said(row);
  };
  const one = () => plan([km(2, 'only one', 10)]);

  it.each<[string, () => void, boolean[]]>([
    ['one workout, nothing sent', () => { one(); club(); }, [false]],
    ['one workout, only the club\'s was sent', () => { one(); club(); sent(0, CLUB); }, [false]],
    ['one workout, their own was sent', () => { one(); club(); sent(0); }, [true]],
    ['two, nothing of theirs was sent', () => { twoOnTuesday(); club(); sent(1, CLUB); sent(2, CLUB); }, [false, false]],
    ['two, the first was sent, the second only by the club', () => { twoOnTuesday(); club(); sent(1); sent(2, CLUB); }, [true, false]],
    ['two, the second was sent', () => { twoOnTuesday(); club(); sent(1, CLUB); sent(2); }, [false, true]],
    ['two, both were sent', () => { twoOnTuesday(); club(); sent(1); sent(2); }, [true, true]],
    ['one, moved to Friday for them', () => { one(); sent(0, PLAN, '2027-01-01'); }, [true]],
    ['two, the second was moved to Friday', () => { twoOnTuesday(); sent(1); sent(2, PLAN, '2027-01-01'); }, [true, true]],
    ['two, the first was moved and the second not sent', () => { twoOnTuesday(); sent(1, PLAN, THU); }, [true, false]],
  ])('%s', async (_, make, said) => {
    make();
    expect(await onWatch()).toEqual(said);
  });

  it("the club's week: a workout moved for them is that of its own day, not of the day it stands on", async () => {
    plan([km(2, 'a', 10), km(4, 'b', 8)], { athlete_id: null });
    sent(0, PLAN, THU);
    const { body } = await board();
    expect(body.workouts.map((w: { date: string; onWatch: boolean }) => [w.date, w.onWatch])).toEqual([[TUE, true], [THU, false]]);
  });

  it('the plan itself was changed to another day: the watch has it on the old one, so it is not there', async () => {
    plan([km(4, 'a', 10)]);
    Object.assign(db.tables.weekly_plans[0].parsed_workouts.workouts[0], { workoutKey: 'day-2-part-1-single', originalKey: 'day-2-part-1-single' });
    sent(0, PLAN, TUE);
    vi.setSystemTime(new Date(`${TUE}T08:00:00+02:00`));
    expect((await board()).body.workouts.map((w: { date: string; onWatch: boolean }) => [w.date, w.onWatch])).toEqual([[THU, false]]);
    vi.setSystemTime(new Date(`${WED}T09:00:00+02:00`));
  });

  it.each([['the name', { name: 'new name' }], ['the note', { description: 'new note' }]])('%s was changed after the send: the watch shows the old one', async (_, change) => {
    one();
    sent(0);
    Object.assign(db.tables.weekly_plans[0].parsed_workouts.workouts[0], change);
    expect(await onWatch()).toEqual([false]);
  });
});
