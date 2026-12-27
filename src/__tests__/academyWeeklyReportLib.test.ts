import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// The library itself, function by function. The routes and the mail that sit on top of
// it are covered in academyWeeklyReport.test.ts.

const compute = vi.fn();
vi.mock('@/lib/academy/report', async (orig) => ({
  ...(await orig<object>()),
  computeAcademyWeekAdherence: (...a: unknown[]) => compute(...a),
}));

type Run = { athlete_id: string | null; distance: number | null; start_time: string | null; activity_type?: string | null };
interface RunQuery { table: string; ids?: string[]; gte?: [string, string]; lt?: [string, string]; range?: [number, number] }

let runs: Run[] = [];
let readResult: ((from: number) => { data: Run[] | null; error: unknown }) | null = null;
const queries: RunQuery[] = [];
const orders: string[] = [];
const createServerClient = vi.fn(() => ({
  from: (table: string) => {
    const q: RunQuery = { table };
    const chain = {
      select: () => chain,
      in: (_c: string, v: string[]) => { q.ids = v; return chain; },
      gte: (c: string, v: string) => { q.gte = [c, v]; return chain; },
      lt: (c: string, v: string) => { q.lt = [c, v]; return chain; },
      order: (c: string) => { orders.push(c); return chain; },
      range: async (from: number, to: number) => {
        q.range = [from, to];
        queries.push(q);
        return readResult ? readResult(from) : { data: runs.slice(from, to + 1), error: null };
      },
    };
    return chain;
  },
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => createServerClient() }));

import {
  buildWeeklyReport, kmWindowOf, mailParams, reportPlanWeek, skipReason, sumRunKm,
  type WeeklyReportData, type WeeklyReportRow,
} from '@/lib/academy/weekly-report';

// 2026-11-15 is a Sunday: plan week 15–21.11, activity week 16–22.11.
const PLAN_WEEK = '2026-11-15';
const KM_WEEK = '2026-11-16';

const run = (athlete_id: string | null, distance: number | null, start_time: string | null, activity_type: string | null = 'running'): Run =>
  ({ athlete_id, distance, start_time, activity_type });

const row = (over: Partial<WeeklyReportRow> = {}): WeeklyReportRow => ({
  athleteId: 'a', name: 'Runner A', completedCount: 3, plannedCount: 4, completionRate: 0.75, avgScore: 0.9, kmWeek: 22.5, ...over,
});
const data = (rows: WeeklyReportRow[]): WeeklyReportData => ({
  weekStart: PLAN_WEEK, weekEnd: '2026-11-21', kmWeekStart: KM_WEEK, kmWeekEnd: '2026-11-22', rows,
});

const adherence = (athleteId: string, name: string, week: object = {}) => ({
  athleteId, name,
  week: { plannedCount: 4, completedCount: 3, completionRate: 0.75, avgScore: 0.9, workouts: [], ...week },
});
const reportOf = (...athletes: unknown[]) => ({ weekStart: PLAN_WEEK, weekEnd: '2026-11-21', athletes });

beforeEach(() => {
  compute.mockReset();
  createServerClient.mockClear();
  queries.length = 0;
  orders.length = 0;
  runs = [];
  readResult = null;
});
afterEach(() => { vi.useRealTimers(); });

describe('reportPlanWeek', () => {
  it.each([
    ['the Sunday itself', '2026-11-15', '2026-11-15'],
    ['a Monday (the activity anchor) goes back to Sunday', '2026-11-16', '2026-11-15'],
    ['the closing Saturday', '2026-11-21', '2026-11-15'],
    ['the next Sunday opens the next week', '2026-11-22', '2026-11-22'],
    ['across a year boundary', '2027-01-01', '2026-12-27'],
  ])('override: %s', (_label, given, sunday) => {
    expect(reportPlanWeek(given)).toBe(sunday);
  });

  it.each([null, undefined, ''])('no override (%j): the last completed plan week', (override) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-23T05:00:00Z')); // the Monday cron
    expect(reportPlanWeek(override)).toBe(PLAN_WEEK);
  });

  it('turns over at midnight in Israel, not at midnight UTC', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-21T21:30:00Z')); // Saturday 23:30 in Israel
    expect(reportPlanWeek(null)).toBe('2026-11-08');
    vi.setSystemTime(new Date('2026-11-21T22:30:00Z')); // Sunday 00:30 in Israel, still Saturday in UTC
    expect(reportPlanWeek(null)).toBe(PLAN_WEEK);
  });
});

describe('kmWindowOf', () => {
  it.each([
    ['2026-11-15', '2026-11-16', '2026-11-22'],
    ['2026-12-27', '2026-12-28', '2027-01-03'], // year boundary
    ['2026-03-22', '2026-03-23', '2026-03-29'], // Israel moves to summer time on 27.3
    ['2026-10-25', '2026-10-26', '2026-11-01'], // and back on 25.10
  ])('plan week %s → Monday %s to Sunday %s', (plan, start, end) => {
    expect(kmWindowOf(plan)).toEqual({ kmWeekStart: start, kmWeekEnd: end });
  });
});

describe('sumRunKm', () => {
  it('no runs → an empty map', () => {
    expect(sumRunKm([], KM_WEEK).size).toBe(0);
  });

  it('adds up per athlete, metres to km', () => {
    const km = sumRunKm([
      run('a', 10000, '2026-11-16T06:00:00+00:00'),
      run('b', 5000, '2026-11-17T06:00:00+00:00'),
      run('a', 2500, '2026-11-18T06:00:00+00:00'),
    ], KM_WEEK);
    expect(Object.fromEntries(km)).toEqual({ a: 12.5, b: 5 });
  });

  it('the week is Monday 00:00 to Sunday 23:59 on the stored wall clock', () => {
    const km = sumRunKm([
      run('before', 1000, '2026-11-15T23:59:59+00:00'),
      run('first', 1000, '2026-11-16T00:00:00+00:00'),
      run('last', 1000, '2026-11-22T23:59:59+00:00'),
      run('after', 1000, '2026-11-23T00:00:00+00:00'),
    ], KM_WEEK);
    expect([...km.keys()]).toEqual(['first', 'last']);
  });

  it('a plan-week (Sunday) key matches nothing: the two anchors never compare', () => {
    expect(sumRunKm([run('a', 10000, '2026-11-16T06:00:00+00:00')], PLAN_WEEK).size).toBe(0);
  });

  it('skips non-runs and rows with no athlete or no start time; an untyped row counts as a run', () => {
    const at = '2026-11-17T06:00:00+00:00';
    const km = sumRunKm([
      run('a', 30000, at, 'cycling'),
      run(null, 10000, at),
      run('a', 10000, null),
      run('untyped', 4000, at, null),
      { athlete_id: 'untyped', distance: 1000, start_time: at },
    ], KM_WEEK);
    expect(Object.fromEntries(km)).toEqual({ untyped: 5 });
  });

  it('a null distance adds 0, never NaN', () => {
    const km = sumRunKm([run('a', null, '2026-11-17T06:00:00+00:00'), run('a', 3000, '2026-11-18T06:00:00+00:00')], KM_WEEK);
    expect(km.get('a')).toBe(3);
  });
});

describe('buildWeeklyReport', () => {
  it('joins plan-week compliance with activity-week km, both windows named', async () => {
    compute.mockResolvedValue(reportOf(adherence('a', 'Runner A')));
    runs = [
      run('a', 7000, '2026-11-15T06:00:00+00:00'), // plan-week Sunday: the previous activity week
      run('a', 10000, '2026-11-16T06:00:00+00:00'),
      run('a', 12500, '2026-11-22T07:00:00+00:00'), // the Sunday after the plan week
    ];
    expect(await buildWeeklyReport(PLAN_WEEK)).toEqual(data([row()]));
  });

  it('reads only the report athletes, from Monday up to the following Monday', async () => {
    compute.mockResolvedValue(reportOf(adherence('a', 'Runner A'), adherence('b', 'Runner B')));
    await buildWeeklyReport(PLAN_WEEK);
    expect(queries).toEqual([{
      table: 'athlete_activities',
      ids: ['a', 'b'],
      gte: ['start_time', '2026-11-16T00:00:00'],
      lt: ['start_time', '2026-11-23T00:00:00'],
      range: [0, 999],
    }]);
  });

  it('the km window follows the week the report answered with, not the raw argument', async () => {
    compute.mockResolvedValue(reportOf(adherence('a', 'Runner A')));
    // A Wednesday two weeks on: the windows must still be the returned report's.
    const out = await buildWeeklyReport('2026-12-02');
    expect(out).toMatchObject({ weekStart: PLAN_WEEK, kmWeekStart: KM_WEEK, kmWeekEnd: '2026-11-22' });
  });

  it('passes the athlete filter through; none given is null (the whole academy)', async () => {
    compute.mockResolvedValue(reportOf());
    await buildWeeklyReport(PLAN_WEEK);
    await buildWeeklyReport(PLAN_WEEK, { onlyAthleteIds: null });
    await buildWeeklyReport(PLAN_WEEK, { onlyAthleteIds: ['b'] });
    expect(compute.mock.calls.map(([o]) => o)).toEqual([
      { weekStart: PLAN_WEEK, onlyAthleteIds: null, runFigures: true },
      { weekStart: PLAN_WEEK, onlyAthleteIds: null, runFigures: true },
      { weekStart: PLAN_WEEK, onlyAthleteIds: ['b'], runFigures: true },
    ]);
  });

  it('no athletes: the windows with no rows, and no activity read', async () => {
    compute.mockResolvedValue(reportOf());
    expect(await buildWeeklyReport(PLAN_WEEK)).toEqual(data([]));
    expect(createServerClient).not.toHaveBeenCalled();
  });

  it('empty week: nobody ran and nothing was planned → zeros, not missing rows', async () => {
    const empty = { plannedCount: 0, completedCount: 0, completionRate: 0, avgScore: 0 };
    compute.mockResolvedValue(reportOf(adherence('a', 'Runner A', empty)));
    readResult = () => ({ data: null, error: null });
    const out = await buildWeeklyReport(PLAN_WEEK);
    expect(out.rows).toEqual([row({ ...empty, kmWeek: 0 })]);
    expect(skipReason(out)).toBe('no planned workouts');
  });

  it('rounds the week total to 0.1 km, after adding up', async () => {
    compute.mockResolvedValue(reportOf(adherence('a', 'Runner A')));
    // 3 × 5.04 = 15.12 → 15.1; rounding each run first would give 15.0.
    runs = ['16', '17', '18'].map((d) => run('a', 5040, `2026-11-${d}T06:00:00+00:00`));
    expect((await buildWeeklyReport(PLAN_WEEK)).rows[0].kmWeek).toBe(15.1);
  });

  it('pages past the 1000-row cap', async () => {
    compute.mockResolvedValue(reportOf(adherence('a', 'Runner A')));
    runs = Array.from({ length: 1001 }, () => run('a', 100, '2026-11-17T06:00:00+00:00'));
    expect((await buildWeeklyReport(PLAN_WEEK)).rows[0].kmWeek).toBe(100.1);
    expect(queries.map((q) => q.range)).toEqual([[0, 999], [1000, 1999]]);
    // Each page in the same order, by something no two runs share.
    expect(orders).toEqual(['id', 'id']);
  });

  it('a failed read on any page throws instead of reporting a short week', async () => {
    compute.mockResolvedValue(reportOf(adherence('a', 'Runner A')));
    const error = new Error('read failed');
    const full = Array.from({ length: 1000 }, () => run('a', 100, '2026-11-17T06:00:00+00:00'));
    readResult = (from) => (from === 0 ? { data: full, error: null } : { data: null, error });
    await expect(buildWeeklyReport(PLAN_WEEK)).rejects.toBe(error);
  });
});

describe('skipReason', () => {
  it('no rows → no academy athletes', () => {
    expect(skipReason(data([]))).toBe('no academy athletes');
  });
  it('nobody had a planned workout → no planned workouts, even if they ran', () => {
    expect(skipReason(data([row({ plannedCount: 0 }), row({ athleteId: 'b', plannedCount: 0 })]))).toBe('no planned workouts');
  });
  it('one athlete with a plan is enough to mail, even with nothing completed', () => {
    expect(skipReason(data([row({ plannedCount: 0 }), row({ athleteId: 'b', plannedCount: 1, completedCount: 0 })]))).toBeNull();
  });
});

describe('mailParams', () => {
  it('carries both windows and every row field except athleteId', () => {
    const { athleteId: _id, ...mailed } = row();
    expect(mailParams(data([row()]))).toEqual({
      weekStart: PLAN_WEEK, weekEnd: '2026-11-21', kmWeekStart: KM_WEEK, kmWeekEnd: '2026-11-22', rows: [mailed],
    });
  });
  it('leaves the report itself untouched (the preview returns both)', () => {
    const report = data([row()]);
    mailParams(report);
    expect(report).toEqual(data([row()]));
  });
  it('no rows → an empty list', () => {
    expect(mailParams(data([])).rows).toEqual([]);
  });
});
