// The club's week kept as one list (the plan builder, the PDF import) has pack 1's paces on top and the other packs'
// beside them. The staff screens graded and measured everybody by pack 1's; the watch gets each pack's own.
// The real readers on a memory database. Synthetic people only. Now is Wednesday 2026-12-16, noon in Israel.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb, type QueryLog } from './helpers/memory-db';

let db: ReturnType<typeof createMemoryDb>;
let fails: (q: QueryLog) => boolean = () => false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const { computeRoster } = await import('@/lib/coach/roster-server');
const { computeWeekKm } = await import('@/lib/coach/week-km');
const { computeTeamGrid } = await import('@/lib/coach/team-grid');
const { computeRunnerMonth } = await import('@/lib/coach/runner-month');
const { loadPackWeekAggregate } = await import('@/lib/club/pack-week');
const { loadClubSummary } = await import('@/lib/club/summary');
const { computeAcademyWeekAdherence, computeAthleteWeekHistory } = await import('@/lib/academy/report');

const NOW = new Date('2026-12-16T10:00:00Z'), WEEK = '2026-12-13';
const pace = (one: number, two: number, three: number, o: object) => ({
  type: 'active', targetType: 'pace', targetPaceMinPerKm: one, targetPaceMaxPerKm: one, group2Pace: { min: two, max: two }, group3Pace: { min: three, max: three }, ...o,
});
const tenKm = (dayOfWeek: number) => ({ dayOfWeek, name: 'קלה', steps: [pace(300, 310, 330, { durationType: 'distance', durationValue: 10000 })] });
/** Forty minutes: how many km that is depends on whose pace it is. 10 for pack 1, 8 for pack 3. */
const forty = (dayOfWeek: number) => ({ dayOfWeek, name: 'טמפו', steps: [pace(240, 260, 300, { durationType: 'time', durationValue: 2400 })] });
const ONE_LIST = { workouts: [tenKm(0), tenKm(1), forty(2)] };
const own = (n: 0 | 1 | 2) => ({ workouts: ONE_LIST.workouts.map((w) => ({ ...w, steps: w.steps.map(({ group2Pace, group3Pace, ...s }) => {
  const p = [s.targetPaceMinPerKm, group2Pace.min, group3Pace.min][n];
  return { ...s, targetPaceMinPerKm: p, targetPaceMaxPerKm: p };
}) })) });
const PER_PACK = { group1: own(0), group2: own(1), group3: own(2) };

const club = (parsed_workouts: object) => { db.tables.weekly_plans = [{ id: 'club', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, parsed_workouts, status: 'pushed', created_at: '2026-12-10T00:00:00Z' }]; };
const runner = (id: string, group_id: string | null, o: object = {}) => db.tables.athletes.push({
  id, coach_id: COACH_ID, name: id, avatar_url: null, group_id, is_academy: false, created_at: '2026-01-01T00:00:00Z', status: 'active', approved: true, role: 'athlete', is_test_account: false, ...o,
});
const ran = (athlete_id: string, day: string, km: number, sec: number) => db.tables.athlete_activities.push({
  id: `${athlete_id}-${day}`, athlete_id, start_time: `${day}T06:00:00Z`, distance: km * 1000, duration: km * sec, moving_duration: km * sec, average_pace: sec, average_hr: null, activity_type: 'running', source: 'garmin', laps: null, executed_workout: null, elevation_gain: 0,
});
/** The week exactly as this pack has it. */
const asPlanned = (id: string, easy: number, tempo: number) => { ran(id, '2026-12-13', 10, easy); ran(id, '2026-12-14', 10, easy); ran(id, '2026-12-15', 2400 / tempo, tempo); };

const roster = async (id = 'c') => (await computeRoster(db.client as never, { now: NOW })).runners.find((r) => r.id === id)!;
const km = async (id = 'c') => (await computeWeekKm(db.client as never, { scope: null, weeks: 1, now: NOW })).runners.find((r) => r.id === id)!.weeks[0]!;
const grid = async (id = 'c') => (await computeTeamGrid(db.client as never, { scope: null, now: NOW })).packs.flatMap((p) => p.runners).find((r) => r.id === id)!.cells.filter((c) => c.kind === 'planned');
const pack = async (id = 'g3') => (await loadPackWeekAggregate(db.client as never, id, { now: NOW }))!;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  fails = () => false;
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'coach_id', 'name', 'avatar_url', 'group_id', 'is_academy', 'created_at', 'approved_at', 'status', 'approved', 'role', 'is_test_account'],
      groups: ['id', 'name', 'coach_id', 'pace_profile'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
      athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'moving_duration', 'average_pace', 'average_hr', 'activity_type', 'source', 'laps', 'executed_workout', 'elevation_gain'],
      workout_feedback: ['athlete_id', 'pain', 'pain_detail', 'difficulty', 'created_at'],
      activity_plan_matches: ['athlete_id', 'weekly_plan_id', 'workout_key', 'activity_id'],
      academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'excluded_reason', 'status'],
      pain_reports: ['id', 'athlete_id', 'area', 'created_at', 'status'],
      pack_attendance: ['pack_id', 'session_date', 'athlete_id', 'status'],
    },
    fail: (q) => (fails(q) ? { code: '57014', message: 'timeout' } : null),
  });
  ['SUB 2:30', 'SUB 2:35', 'SUB 2:45'].forEach((marathonGoal, i) => db.tables.groups.push({ id: `g${i + 1}`, name: `Group ${i + 1}`, coach_id: COACH_ID, pace_profile: { marathonGoal } }));
  runner('a', 'g1'); asPlanned('a', 300, 240);
  for (const id of ['c', 'c2', 'c3', 'c4']) { runner(id, 'g3'); asPlanned(id, 330, 300); }
  club(ONE_LIST);
});

describe('the staff roster', () => {
  it.each([['one list', ONE_LIST], ['a list per pack', PER_PACK]])('%s: a runner of pack 3 who ran the week as written has all of it', async (_n, parsed) => {
    club(parsed);
    expect((await roster()).weekExec).toEqual({ done: 3, of: 3, pct: 100 });
    expect((await roster()).accuracy.at(-1)).toMatchObject({ pct: 100, done: 3, of: 3 });
    expect((await roster('a')).weekExec.pct).toBe(100);
    expect(await roster()).toMatchObject({ weekTarget: 28, toDateTarget: 28 });
  });

  it("easy days at pack 1's pace are too fast for pack 3", async () => {
    db.tables.athlete_activities = [];
    ran('c', '2026-12-13', 10, 300); ran('c', '2026-12-14', 10, 300); ran('c', '2026-12-15', 10, 240);
    expect((await roster()).offBand).not.toBeNull();
  });
});

describe('the graded weeks', () => {
  it("planned km of a session by time are the pack's", async () => {
    expect(await km()).toMatchObject({ planned: 28, plannedToDate: 28, done: 28, pct: 100 });
    expect((await grid()).map((c) => c.plannedKm)).toEqual([10, 10, 8]);
    expect((await km('a')).planned).toBe(30);
  });
});

describe("the pack's week", () => {
  it("its planned km are its own", async () => {
    expect(await pack()).toMatchObject({ sessionsPlanned: 12, sessionsDone: 12, kmPlanned: 112, kmDone: 112, kmDonePct: 100 });
  });
});

describe('the club summary', () => {
  it('counts sessions only: the same from one list and from a list per pack', async () => {
    const pct = async () => (await loadClubSummary(db.client as never, { isStaff: true }, NOW)).adherence.byPack.map((p) => p.pct.at(-1));
    db.tables.athlete_activities = db.tables.athlete_activities.filter((r) => r.id !== 'c-2026-12-14');
    expect(await pct()).toEqual([100, 92]);
    club(PER_PACK);
    expect(await pct()).toEqual([100, 92]);
  });
});

describe('packs that are not clear: no grade, never pack 1\'s', () => {
  const unclear: Array<[string, () => void]> = [
    ['two packs with one goal', () => { db.tables.groups[2]!.pace_profile = { marathonGoal: 'SUB 2:35' }; }],
    ['the packs were not read', () => { fails = (q) => q.table === 'groups' && !!q.columns?.includes('pace_profile'); }],
  ];
  describe.each(unclear)('%s', (_n, make) => {
    it.each([['one list', ONE_LIST], ['a list per pack', PER_PACK]])('%s: what was run stays, the grade is empty', async (_m, parsed) => {
      make(); club(parsed);
      const { club: totals } = await computeRoster(db.client as never, { now: NOW });
      for (const id of ['a', 'c']) {
        const r = await roster(id);
        expect(r.weekExec).toEqual({ done: 3, of: 3, pct: null });
        expect(r.accuracy.at(-1)).toMatchObject({ pct: null, done: 3, of: 3 });
        expect([r.offBand, r.slowBand]).toEqual([null, null]);
        expect(r.strip.slice(0, 3).map((d) => d.s)).toEqual(['done', 'done', 'done']);
      }
      expect(totals).toMatchObject({ execPct: null, execDone: 15, execOf: 15 });
      expect((await km()).pct).toBeNull();
      expect((await grid()).map((c) => [c.color, c.pct])).toEqual([['grey', null], ['grey', null], ['grey', null]]);
      const p = await pack();
      expect(p).toMatchObject({ hidden: false, sessionsPlanned: 12, sessionsDone: 12, kmDonePct: null });
      expect(p.trend!.at(-1)!.donePct).toBeNull();
    });

    it('sessions by distance are as many km for every pack: their share stays', async () => {
      make(); club({ workouts: [tenKm(0), tenKm(1)] });
      expect((await roster()).weekExec.pct).toBeNull();
      expect(await pack()).toMatchObject({ kmPlanned: 80, kmDone: 112, kmDonePct: 140 });
      expect((await km()).pct).toBe(140);
    });

    it('one pace for everybody needs no pack: graded as always', async () => {
      make(); club(own(2));
      expect((await roster()).weekExec.pct).toBe(100);
      expect((await pack()).kmDonePct).toBe(100);
    });
  });

  it("a runner's month: grey as on the grid, and what was run is done; packs that were not read are an error", async () => {
    const month = () => computeRunnerMonth(db.client as never, { athleteId: 'c', scope: null, now: NOW });
    unclear[0]![1]();
    const m = (await month())!;
    const week = m.weeks.find((w) => w.week === WEEK)!;
    expect(week).toMatchObject({ sessions: 3, done: 3, doneKm: 28 });
    expect(week.days.slice(0, 3).map((d) => [d.color, d.pct])).toEqual([['grey', null], ['grey', null], ['grey', null]]);
    expect(m.summary).toMatchObject({ green: 0, grey: 3 });
    unclear[1]![1]();
    await expect(month()).rejects.toMatchObject({ code: '57014' });
  });

  it("a session nobody ran is still missed on the grid", async () => {
    unclear[0]![1]();
    db.tables.athlete_activities = db.tables.athlete_activities.filter((r) => r.id !== 'c-2026-12-14');
    expect((await grid()).map((c) => c.color)).toEqual(['grey', 'red', 'grey']);
  });
});

describe("the trainee's own report and history", () => {
  const report = async () => (await computeAcademyWeekAdherence({ weekStart: WEEK, onlyAthleteId: 't' })).athletes[0]!.week;
  const history = async () => (await computeAthleteWeekHistory({ athleteId: 't', fromWeek: '2026-12-06', toWeek: WEEK })).at(-1)!;
  const midKm = (p: { distanceMin: number; distanceMax: number }) => (p.distanceMin + p.distanceMax) / 2;
  const planned = async () => (await report()).workouts.reduce((s, w) => s + midKm(w.planned), 0);
  const tested = () => db.tables.academy_tests.push({ id: 'x', athlete_id: 't', test_date: '2026-11-01', protocol: '30min', duration_sec: 1800, distance_m: 6000, excluded_reason: null, status: 'approved' });
  beforeEach(() => { runner('t', 'g3', { is_academy: true }); asPlanned('t', 330, 300); });

  it('no test: the history has the same planned km as the report, their pack\'s', async () => {
    expect(await planned()).toBe(28000);
    expect((await history()).plannedM).toBe(28000);
  });

  it('with a test both are as they were', async () => {
    tested();
    expect(await planned()).toBe(30000);
    expect((await history()).plannedM).toBe(30000);
  });

  it('a week their coach wrote is as written, and needs no test', async () => {
    db.tables.weekly_plans.push({ id: 'mine', coach_id: COACH_ID, athlete_id: 't', week_start_date: WEEK, parsed_workouts: ONE_LIST, status: 'pushed', created_at: '2026-12-11T00:00:00Z' });
    fails = (q) => q.table === 'academy_tests';
    expect(await planned()).toBe(30000);
    expect((await history()).plannedM).toBe(30000);
  });

  it('the tests cannot be read: an error, not pack 1\'s paces', async () => {
    fails = (q) => q.table === 'academy_tests';
    await expect(report()).rejects.toMatchObject({ code: '57014' });
    await expect(history()).rejects.toMatchObject({ code: '57014' });
  });

  it('the tests cannot be read, and the week has one pace for everybody: nothing to ask', async () => {
    club(own(2));
    fails = (q) => q.table === 'academy_tests';
    expect((await history()).plannedM).toBe(28000);
  });
});
