import { describe, it, expect, vi, beforeEach } from 'vitest';
import { COACH_ID } from '@/lib/constants';

// The weekly report over the REAL compliance engine (academyWeeklyReportLib.test.ts mocks
// it), on an in-memory database that applies the filters it is given. What is pinned here
// lives between the two modules: which plan rows a week picks up when it has no plan of its
// own, and which side of the report (plan week / activity week) a Sunday run lands on.

type Row = Record<string, unknown>;
let db: Record<string, Row[]> = {};

/** Timestamps compare as instants (a bound without a zone is UTC, as in Postgres); the rest as strings. */
const comparable = (v: unknown): number | string => {
  const s = String(v);
  if (!s.includes('T')) return s;
  return Date.parse(/(Z|[+-]\d\d:\d\d)$/.test(s) ? s : `${s}Z`);
};

function from(table: string) {
  let rows = [...(db[table] ?? [])];
  const keep = (test: (r: Row) => boolean) => { rows = rows.filter(test); return chain; };
  const chain = {
    select: () => chain,
    eq: (c: string, v: unknown) => keep((r) => r[c] === v),
    is: (c: string, v: unknown) => keep((r) => (r[c] ?? null) === v),
    in: (c: string, v: unknown[]) => keep((r) => v.includes(r[c])),
    gte: (c: string, v: unknown) => keep((r) => comparable(r[c]) >= comparable(v)),
    lte: (c: string, v: unknown) => keep((r) => comparable(r[c]) <= comparable(v)),
    lt: (c: string, v: unknown) => keep((r) => comparable(r[c]) < comparable(v)),
    order: (c: string, o?: { ascending?: boolean }) => {
      rows.sort((a, b) => String(a[c]).localeCompare(String(b[c])) * (o?.ascending === false ? -1 : 1));
      return chain;
    },
    range: async (a: number, b: number) => ({ data: rows.slice(a, b + 1), error: null }),
    then: <T>(resolve: (v: { data: Row[]; error: null }) => T) => Promise.resolve({ data: rows, error: null }).then(resolve),
  };
  return chain;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from }) }));
vi.mock('@/lib/academy/settings-server', async () => {
  const { DEFAULT_TOLERANCES } = await import('@/lib/academy/adherence');
  return { loadAcademySettings: async () => ({ tolerances: DEFAULT_TOLERANCES }) };
});
vi.mock('@/lib/pace-band/server', () => ({
  paceBandTolerancesFor: async (_db: unknown, base: unknown) => () => base,
}));

import { buildWeeklyReport, reportPlanWeek, skipReason } from '@/lib/academy/weekly-report';

// 2026-11-15 is a Sunday: plan week 15–21.11, activity week 16–22.11.
const WEEK = '2026-11-15';
const NEXT_WEEK = '2026-11-22';
const [SUN, MON, TUE, SAT] = [0, 1, 2, 6];

/** In a pack too, so the club's week is theirs while they have none of their own (academyOnlyNoWeek.test.ts has the others). */
const trainee = (id: string): Row =>
  ({ id, name: `Runner ${id}`, coach_id: COACH_ID, is_academy: true, approved: true, status: 'active', group_id: 'g1' });

/** A plan of 10 km days. `athleteId` null = the shared club plan. */
const plan = (weekStart: string, days: number[], athleteId: string | null = null, extra: Row = {}): Row => ({
  id: `plan-${athleteId ?? 'club'}-${weekStart}`,
  coach_id: COACH_ID,
  athlete_id: athleteId,
  week_start_date: weekStart,
  status: 'pushed',
  created_at: '2026-11-01T08:00:00Z',
  parsed_workouts: {
    workouts: days.map((dayOfWeek) => ({ dayOfWeek, name: `Day ${dayOfWeek}`, distanceMinKm: 10, steps: [], ...extra })),
  },
});

const run = (athleteId: string, at: string, km = 10): Row => ({
  id: `run-${athleteId}-${at}`, athlete_id: athleteId, start_time: `${at}+00:00`,
  distance: km * 1000, duration: km * 300, moving_duration: null, average_pace: 300,
  activity_type: 'running', source: 'garmin',
});

/** The numbers that tell the two weeks apart, per athlete. */
const summary = async (week: string) => {
  const report = await buildWeeklyReport(week);
  return Object.fromEntries(report.rows.map((r) => [r.athleteId, { planned: r.plannedCount, done: r.completedCount, km: r.kmWeek }]));
};

beforeEach(() => {
  db = { athletes: [trainee('a')], groups: [], weekly_plans: [], athlete_activities: [], activity_plan_matches: [], athlete_pack_history: [] };
});

describe('a week with no plan', () => {
  it('still reports the km that was run, with zero compliance and no mail', async () => {
    db.athlete_activities = [run('a', '2026-11-17T06:00:00', 12)];
    const report = await buildWeeklyReport(WEEK);
    expect(report.rows).toEqual([
      { athleteId: 'a', name: 'Runner a', plannedCount: 0, completedCount: 0, completionRate: 0, avgScore: 0, kmWeek: 12 },
    ]);
    expect(skipReason(report)).toBe('no planned workouts');
  });

  it('never borrows the plan of the week before or after', async () => {
    db.weekly_plans = [plan('2026-11-08', [MON]), plan(NEXT_WEEK, [MON])];
    db.athlete_activities = [run('a', '2026-11-16T06:00:00')];
    expect(await summary(WEEK)).toEqual({ a: { planned: 0, done: 0, km: 10 } });
  });

  it("a plan keyed to the Monday (the activity anchor) is not this week's plan", async () => {
    db.weekly_plans = [plan('2026-11-16', [MON])];
    db.athlete_activities = [run('a', '2026-11-16T06:00:00')];
    expect(await summary(WEEK)).toEqual({ a: { planned: 0, done: 0, km: 10 } });
  });

  it("one trainee's personal plan is not handed to a trainee without one, and is enough to mail", async () => {
    db.athletes = [trainee('a'), trainee('b')];
    db.weekly_plans = [plan(WEEK, [MON], 'a')];
    db.athlete_activities = [run('a', '2026-11-16T06:00:00'), run('b', '2026-11-16T06:00:00', 8)];
    const report = await buildWeeklyReport(WEEK);
    expect(report.rows).toMatchObject([
      { athleteId: 'a', plannedCount: 1, completedCount: 1, kmWeek: 10 },
      { athleteId: 'b', plannedCount: 0, completedCount: 0, kmWeek: 8 },
    ]);
    expect(skipReason(report)).toBeNull();
  });

  it('an empty personal plan (a week off) wins over the club plan', async () => {
    db.athletes = [trainee('a'), trainee('b')];
    db.weekly_plans = [plan(WEEK, [MON, TUE]), plan(WEEK, [], 'a')];
    expect(await summary(WEEK)).toEqual({ a: { planned: 0, done: 0, km: 0 }, b: { planned: 2, done: 0, km: 0 } });
  });

  it('a week of optional sessions only counts as nothing planned', async () => {
    db.weekly_plans = [plan(WEEK, [MON], null, { optional: true })];
    db.athlete_activities = [run('a', '2026-11-16T06:00:00')];
    const report = await buildWeeklyReport(WEEK);
    expect(report.rows).toMatchObject([{ plannedCount: 0, completedCount: 0, kmWeek: 10 }]);
    expect(skipReason(report)).toBe('no planned workouts');
  });
});

describe('plan week vs activity week', () => {
  it('the opening Sunday: its workout is done, its km belong to the week before', async () => {
    db.weekly_plans = [plan(WEEK, [SUN])];
    db.athlete_activities = [run('a', '2026-11-15T06:00:00')];
    expect(await summary(WEEK)).toEqual({ a: { planned: 1, done: 1, km: 0 } });
    expect(await summary('2026-11-08')).toEqual({ a: { planned: 0, done: 0, km: 10 } });
  });

  it('the Sunday after: its km count, but it completes nothing in this plan week', async () => {
    db.weekly_plans = [plan(WEEK, [SUN])];
    db.athlete_activities = [run('a', '2026-11-22T06:00:00')];
    expect(await summary(WEEK)).toEqual({ a: { planned: 1, done: 0, km: 10 } });
  });

  it('Monday to Saturday count on both sides, up to the last minute of Saturday', async () => {
    db.weekly_plans = [plan(WEEK, [MON, SAT])];
    db.athlete_activities = [run('a', '2026-11-16T00:00:00'), run('a', '2026-11-21T23:59:00')];
    expect(await summary(WEEK)).toEqual({ a: { planned: 2, done: 2, km: 20 } });
  });

  it('over consecutive reports a Sunday run is counted once on each side, never twice', async () => {
    db.weekly_plans = [plan(WEEK, [SUN, TUE]), plan(NEXT_WEEK, [SUN])];
    db.athlete_activities = [
      run('a', '2026-11-15T06:00:00', 9),
      run('a', '2026-11-17T06:00:00', 10),
      run('a', '2026-11-22T06:00:00', 11),
    ];
    expect(await summary('2026-11-08')).toEqual({ a: { planned: 0, done: 0, km: 9 } });
    expect(await summary(WEEK)).toEqual({ a: { planned: 2, done: 2, km: 21 } });
    expect(await summary(NEXT_WEEK)).toEqual({ a: { planned: 1, done: 1, km: 0 } });
  });

  it('asked for by its Monday, the report is the same plan week', async () => {
    db.weekly_plans = [plan(WEEK, [SUN])];
    db.athlete_activities = [run('a', '2026-11-15T06:00:00'), run('a', '2026-11-22T06:00:00')];
    const byMonday = await buildWeeklyReport(reportPlanWeek('2026-11-16'));
    expect(byMonday).toEqual(await buildWeeklyReport(WEEK));
    expect(byMonday).toMatchObject({ weekStart: WEEK, weekEnd: '2026-11-21', kmWeekStart: '2026-11-16', kmWeekEnd: '2026-11-22' });
  });

  it('across the new year the two weeks still differ by one day', async () => {
    db.weekly_plans = [plan('2026-12-27', [SUN, SAT])];
    db.athlete_activities = [
      run('a', '2026-12-27T06:00:00', 9), // plan week only
      run('a', '2027-01-02T06:00:00', 10), // both
      run('a', '2027-01-03T06:00:00', 11), // activity week only
    ];
    expect(await summary('2026-12-27')).toEqual({ a: { planned: 2, done: 2, km: 21 } });
  });
});
