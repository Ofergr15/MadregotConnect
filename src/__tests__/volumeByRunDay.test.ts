// G-34: km by month and by year counts each run on its own day (switch volume_by_run_day, off). Synthetic rows, fixed clock.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { periodAxis } from '@/lib/athletes/volume-by-day';
import { buildYearTotals } from '@/lib/athletes/profile-stats';
import { createMemoryDb } from './helpers/memory-db';

let db: ReturnType<typeof createMemoryDb>;
let switchUnread = false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/plans/week-target-history', () => ({ fetchWeekTargets: async () => new Map() }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'a', isStaff: false, isSuperUser: false, role: 'athlete' } }),
}));

const { GET } = await import('@/app/api/athletes/volume-history/route');

const on = (scope_type = 'club', scope_id = '*', enabled = true) => {
  db.tables.feature_enablements.push({ feature: 'volume_by_run_day', scope_type, scope_id, enabled });
};
let n = 0;
const run = (start_time: string, km: number, over: object = {}) => {
  n += 1;
  const row = { id: String(n).padStart(6, '0'), athlete_id: 'a', start_time, distance: km * 1000, duration: 1800, activity_type: 'running', elevation_gain: 10, ...over };
  db.tables.athlete_activities.push(row);
  return row;
};
interface Bar { weekStart: string; km: number; runs: number; durationSec: number; climbM: number }
const ask = async (q: string) => {
  const res = await GET(new Request(`http://x/api/athletes/volume-history?athleteId=a&${q}`));
  expect(res.status).toBe(200);
  return (await res.json()) as { series: Bar[]; peakKm: number; avgKm: number; weeksReturned: number; countedBy?: string };
};
const km = (b: { series: Bar[] }) => Object.fromEntries(b.series.map((s) => [s.weekStart, s.km]));
const at = (iso: string) => vi.setSystemTime(new Date(iso));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  at('2027-01-03T10:00:00Z'); // Sunday, the last day of the week 28.12-3.1
  switchUnread = false;
  db = createMemoryDb({
    schema: {
      athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'activity_type', 'elevation_gain'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled'],
    },
    maxRows: 1000,
    fail: (q) => (switchUnread && q.table === 'feature_enablements' ? { code: '57014', message: 'timeout' } : null),
  });
});
afterEach(() => { vi.useRealTimers(); });

describe('the week 28.12-3.1', () => {
  beforeEach(() => {
    run('2026-12-29T07:00:00+00:00', 10);
    run('2026-12-31T23:50:00+00:00', 5);
    run('2027-01-01T00:10:00+00:00', 7);
    run('2027-01-03T08:00:00+00:00', 20);
  });

  it('on: 1-3 January is January, in the months and in the years', async () => {
    on();
    const months = await ask('granularity=month&periods=3');
    expect(km(months)).toEqual({ '2026-11': 0, '2026-12': 15, '2027-01': 27 });
    expect(months.series[2]).toEqual({ weekStart: '2027-01', km: 27, runs: 2, durationSec: 3600, climbM: 20 });
    expect(months).toMatchObject({ countedBy: 'day', peakKm: 27, avgKm: 21, weeksReturned: 3 });
    expect(km(await ask('granularity=year&periods=2'))).toEqual({ '2026': 15, '2027': 27 });
  });

  it.each([
    ['no row', () => {}],
    ['a row that says off', () => on('club', '*', false)],
    ['on for one runner only', () => on('athlete', 'a')],
    ['on for the academy only', () => on('academy', 'academy')],
    ['not read', () => { on(); switchUnread = true; }],
  ])('off (%s): the whole week in December and no January, as before', async (_n, set) => {
    set();
    const body = await ask('granularity=month&periods=3');
    expect(km(body)).toEqual({ '2026-10': 0, '2026-11': 0, '2026-12': 42 });
    expect(body).not.toHaveProperty('countedBy');
    expect(km(await ask('granularity=year&periods=2'))).toEqual({ '2025': 0, '2026': 42 });
  });

  it('the weeks are the same on and off, and do not ask for the switch', async () => {
    const off = await ask('weeks=3');
    expect(km(off)).toEqual({ '2026-12-14': 0, '2026-12-21': 0, '2026-12-28': 42 });
    on();
    expect(await ask('weeks=3')).toEqual(off);
    expect(db.log.some((q) => q.table === 'feature_enablements')).toBe(false);
  });

  it('on together with week=plan: months by the run\'s day, weeks Sunday to Saturday, the same runs in both', async () => {
    on();
    const months = await ask('granularity=month&periods=2&week=plan');
    expect(km(months)).toEqual({ '2026-12': 15, '2027-01': 27 });
    expect(months).toMatchObject({ countedBy: 'day', weekStartsOn: 'sunday' });
    expect(months.series).toEqual((await ask('granularity=month&periods=2')).series);
    expect(km(await ask('granularity=year&periods=2&week=plan'))).toEqual({ '2026': 15, '2027': 27 });
    const weeks = await ask('weeks=2&week=plan');
    expect(km(weeks)).toEqual({ '2026-12-27': 22, '2027-01-03': 20 });
    expect(weeks).toMatchObject({ weekStartsOn: 'sunday' });
    expect(weeks).not.toHaveProperty('countedBy');
  });

  it('on without week=plan: no weekStartsOn; off with week=plan: whole Sunday weeks and no countedBy', async () => {
    const off = await ask('granularity=month&periods=2&week=plan');
    expect(km(off)).toEqual({ '2026-12': 22, '2027-01': 20 });
    expect(off).toMatchObject({ weekStartsOn: 'sunday' });
    expect(off).not.toHaveProperty('countedBy');
    on();
    expect(await ask('granularity=month&periods=2')).not.toHaveProperty('weekStartsOn');
  });

  it('on: the bar of the year is the "km this year" tile', async () => {
    on();
    const year = (await ask('granularity=year&periods=1')).series[0];
    const tile = buildYearTotals(db.tables.athlete_activities as never, 2027);
    expect([Math.round(year.km), year.runs]).toEqual([tile.yearKm, tile.yearRuns]);
  });
});

describe('on', () => {
  beforeEach(() => on());

  it('Israel midnight on 31.12: January has a bar from 00:00 in Israel, while it is still December in UTC', async () => {
    at('2026-12-31T21:59:00Z');
    expect((await ask('granularity=month&periods=2')).series.map((s) => s.weekStart)).toEqual(['2026-11', '2026-12']);
    at('2026-12-31T22:01:00Z');
    expect((await ask('granularity=month&periods=2')).series.map((s) => s.weekStart)).toEqual(['2026-12', '2027-01']);
    expect((await ask('granularity=year&periods=2')).series.map((s) => s.weekStart)).toEqual(['2026', '2027']);
  });

  it('a leap February: the 29th is February', async () => {
    at('2028-03-02T10:00:00Z');
    run('2028-02-28T07:00:00+00:00', 4); run('2028-02-29T23:30:00+00:00', 8); run('2028-03-01T06:00:00+00:00', 16);
    expect(km(await ask('granularity=month&periods=3'))).toEqual({ '2028-01': 0, '2028-02': 12, '2028-03': 16 });
  });

  it('a run with no distance, no time or an unreadable date, and a ride, add nothing; a run with no type counts', async () => {
    run('2027-01-01T07:00:00+00:00', 0);
    run('2027-01-01T08:00:00+00:00', 0, { distance: null });
    run('2027-01-01T09:00:00+00:00', 5, { duration: 0 });
    run('2027-01-01T10:00:00+00:00', 30, { activity_type: 'cycling' });
    run('unreadable', 5);
    run('2027-01-02T10:00:00+00:00', 6, { activity_type: null });
    expect((await ask('granularity=month&periods=1')).series).toEqual([{ weekStart: '2027-01', km: 6, runs: 1, durationSec: 1800, climbM: 10 }]);
  });

  it('more than 1,000 runs: every one is counted once', async () => {
    for (let i = 0; i < 2300; i += 1) run(`2026-${String((i % 12) + 1).padStart(2, '0')}-15T07:00:00+00:00`, 1);
    const [y] = (await ask('granularity=year&periods=2')).series;
    expect(y).toMatchObject({ weekStart: '2026', km: 2300, runs: 2300 });
  });

  it('the sum is rounded once, not run by run or week by week', async () => {
    for (const d of ['04', '11', '18', '25']) run(`2026-12-${d}T07:00:00+00:00`, 10.04);
    expect(km(await ask('granularity=month&periods=2'))['2026-12']).toBe(40.2);
  });

  it('another runner\'s runs are not in it', async () => {
    run('2027-01-01T07:00:00+00:00', 9, { athlete_id: 'b' });
    expect(km(await ask('granularity=month&periods=1'))).toEqual({ '2027-01': 0 });
  });
});

it('the axis crosses years', () => {
  expect(periodAxis('month', 14, '2027-01-01')).toEqual(['2025-12', ...Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`), '2027-01']);
  expect(periodAxis('year', 3, '2027-01-01')).toEqual(['2025', '2026', '2027']);
});
