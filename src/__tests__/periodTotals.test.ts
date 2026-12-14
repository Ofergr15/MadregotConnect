import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { join } from 'path';
import { createMemoryDb, uid } from './helpers/memory-db';
import { expectIosContract } from './helpers/ios-contract';
import { activityMonth, countsInTotals, currentPeriod, km1, kmWhole, periodTotals, periodTotalsByAthlete } from '@/lib/activities/period-totals';
import { buildMonthTotals, buildYearTotals } from '@/lib/athletes/profile-stats';

/**
 * Task 256: one year/month km + run-count helper for the profile, the stat tiles, the monthly
 * leaderboard and the most-improved champion — same qualifying rule, the run's own wall-clock
 * month, Israel's "today", both ends bounded. Edge cases: New Year and the DST switches.
 */

const run = (start_time: string, o: Record<string, unknown> = {}) => ({ start_time, distance: 10_000, duration: 3000, activity_type: 'running', ...o });

describe('the qualifying rule', () => {
  it('a run type or no type, with distance AND duration', () => {
    expect(countsInTotals(run('2026-12-01T07:00:00+00:00'))).toBe(true);
    expect(countsInTotals(run('2026-12-01T07:00:00+00:00', { activity_type: null }))).toBe(true);
    expect(countsInTotals(run('2026-12-01T07:00:00+00:00', { activity_type: 'street_running' }))).toBe(true);
    expect(countsInTotals(run('2026-12-01T07:00:00+00:00', { activity_type: 'cycling' }))).toBe(false);
    expect(countsInTotals(run('2026-12-01T07:00:00+00:00', { duration: 0 }))).toBe(false);
    expect(countsInTotals(run('2026-12-01T07:00:00+00:00', { distance: 0 }))).toBe(false);
  });
});

describe('New Year', () => {
  // start_time is the runner's wall clock stored as UTC (Convention A).
  const eve = run('2026-12-31T23:50:00+00:00', { distance: 5_000 });
  const morning = run('2027-01-01T00:10:00+00:00', { distance: 7_000 });
  it('a 23:50 run on 31 Dec is December 2026; a 00:10 run on 1 Jan is January 2027', () => {
    expect(activityMonth(eve.start_time)).toBe('2026-12');
    expect(activityMonth(morning.start_time)).toBe('2027-01');
    expect(periodTotals([eve, morning], { year: 2026 })).toEqual({ meters: 5_000, runs: 1 });
    expect(periodTotals([eve, morning], { year: 2027 })).toEqual({ meters: 7_000, runs: 1 });
    expect(periodTotals([eve, morning], { month: '2026-12' })).toEqual({ meters: 5_000, runs: 1 });
  });
  it('"this year" flips at Israel midnight, not UTC midnight', () => {
    // 22:30 UTC on 31 Dec = 00:30 on 1 Jan in Israel (UTC+2 in winter)
    expect(currentPeriod(new Date('2026-12-31T22:30:00Z'))).toMatchObject({ year: 2027, month: '2027-01', today: '2027-01-01' });
    expect(currentPeriod(new Date('2026-12-31T21:30:00Z'))).toMatchObject({ year: 2026, month: '2026-12' });
  });
  it('the profile year/month rows read the same helper', () => {
    expect(buildYearTotals([eve, morning], 2027)).toEqual({ year: 2027, yearKm: 7, yearRuns: 1 });
    expect(buildMonthTotals([eve, morning], '2027-01-01')).toMatchObject({ monthKm: 7, monthRuns: 1, monthDay: 1 });
  });
});

describe('DST', () => {
  it('a run on the night the clocks move stays in its own month (wall clock, no offset maths)', () => {
    // Israel: DST ends 25 Oct 2026, starts 26 Mar 2027 (02:00 → 03:00).
    const octLate = run('2026-10-31T23:30:00+00:00');
    const marchNight = run('2027-03-26T02:30:00+00:00');
    const aprilFirst = run('2027-04-01T00:05:00+00:00');
    expect(periodTotals([octLate], { month: '2026-10' }).runs).toBe(1);
    expect(periodTotals([marchNight, aprilFirst], { month: '2027-03' }).runs).toBe(1);
    expect(periodTotals([marchNight, aprilFirst], { month: '2027-04' }).runs).toBe(1);
  });
  it('"this month" across the summer-time boundary', () => {
    // 31 Mar 2027 21:30 UTC = 1 Apr 00:30 in Israel (UTC+3 in summer)
    expect(currentPeriod(new Date('2027-03-31T21:30:00Z')).month).toBe('2027-04');
    // 31 Oct 2026 22:30 UTC = 1 Nov 00:30 in Israel (UTC+2 after the switch)
    expect(currentPeriod(new Date('2026-10-31T22:30:00Z')).month).toBe('2026-11');
    expect(currentPeriod(new Date('2026-10-31T21:30:00Z')).month).toBe('2026-10');
  });
});

describe('bounds and rounding', () => {
  it('a future-dated row is not "this month" any more (both ends bounded); junk dates are skipped', () => {
    expect(periodTotals([run('2026-12-03T07:00:00+00:00'), run('2027-02-01T07:00:00+00:00'), run('not a date')], { month: '2026-12' })).toEqual({ meters: 10_000, runs: 1 });
  });
  it('per athlete, rounded once on the sum', () => {
    const rows = [1, 2, 3].map(() => ({ ...run('2026-12-03T07:00:00+00:00', { distance: 3_333 }), athlete_id: 'a' }));
    const t = periodTotalsByAthlete(rows, { month: '2026-12' }).get('a')!;
    expect(t).toEqual({ meters: 9_999, runs: 3 });
    expect(km1(t.meters)).toBe(10);
    expect(kmWhole(t.meters)).toBe(10);
  });
});

// ── the stat tiles agree with the profile ────────────────────────────────────
const ATHLETE = uid();
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: ATHLETE, isStaff: false, isSuperUser: false } }),
  mayActFor: () => true,
}));
const { GET: summary } = await import('@/app/api/athletes/summary/route');

describe('/api/athletes/summary thisMonthRuns = the profile month tile', () => {
  afterEach(() => vi.useRealTimers());
  it('same rows → same count (street_running counts, a zero-duration row and a future row do not)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T10:00:00Z'));
    db = createMemoryDb({
      schema: {
        athlete_activities: ['id', 'athlete_id', 'activity_type', 'start_time', 'distance', 'duration'],
        athletes: ['id', 'week_start_day'],
      },
    });
    db.tables.athletes.push({ id: ATHLETE, week_start_day: 1 });
    const rows = [
      run('2026-12-01T00:10:00+00:00'),
      run('2026-12-10T07:00:00+00:00', { activity_type: 'street_running' }),
      run('2026-12-11T07:00:00+00:00', { duration: 0 }),
      run('2026-11-30T23:50:00+00:00'),
      run('2027-01-05T07:00:00+00:00'),
    ];
    for (const r of rows) db.tables.athlete_activities.push({ id: uid(), athlete_id: ATHLETE, ...r });
    const body = await (await summary(new Request(`http://x/api/athletes/summary?athleteId=${ATHLETE}`))).json();
    const profile = buildMonthTotals(rows as never, currentPeriod().today);
    expect(profile.monthRuns).toBe(2);
    expect(body.thisMonthRuns).toBe(profile.monthRuns);
    expectIosContract('athletes.summary', body);
  });
});

describe('the boards read the shared helper (ratchet)', () => {
  const SRC = fileURLToPath(new URL('../', import.meta.url));
  for (const f of ['app/api/athletes/summary/route.ts', 'app/api/groups/leaderboard/route.ts', 'app/api/records/champions/route.ts', 'lib/athletes/profile-stats.ts']) {
    it(f, () => expect(readFileSync(join(SRC, f), 'utf8')).toMatch(/@\/lib\/activities\/period-totals/));
  }
});
