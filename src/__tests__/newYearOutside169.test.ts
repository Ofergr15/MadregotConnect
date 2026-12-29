import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, state } from './helpers/approval-db';

/** Item 169, outside the training board: Thursday 31.12.2026 18:00 to Monday 4.1.2027. Israel time, whatever the server's zone. */
vi.mock('@/lib/supabase/server', async () => { const h = await import('./helpers/approval-db'); return { createServerClient: () => h.db }; });
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => {}), localesForAthletes: async () => new Map() }));

const { checkAndAwardChallenges, computeMetricValue } = await import('@/lib/challenges/engine');
const { previousCompletedMonthRange } = await import('@/lib/badges/award-engine');
const { currentPeriod, periodTotalsByAthlete } = await import('@/lib/activities/period-totals');
const { israelMonthRange, sumPeriod } = await import('@/lib/records/period');
const { board } = await import('@/lib/champions/table');
const { buildUpcoming, daysBetween } = await import('@/lib/events/upcoming');
const { isRemindable } = await import('@/lib/events/rsvp-reminder');
const { annualPeriod, recentBirthday, upcomingBirthday } = await import('@/lib/stories/schedule');
const { decideStoryGate } = await import('@/lib/stories/gate');
const { runAnnualStoryPushes } = await import('@/lib/stories/runners');
const { yearWindow } = await import('@/lib/birthday-year/stats');
const { buildProfileHeadline } = await import('@/lib/athletes/profile-headline');
const { prTrend } = await import('@/lib/profile/pr-trend');
const { yearBests, timelineDateParts } = await import('@/lib/prs/record-history');
const { activityDayRelation, israelToday } = await import('@/lib/utils');
const { monthWindow } = await import('@/lib/coach/month-summary');
const { lastMonth } = await import('@/lib/month-story/server');
const { kmWindowOf, reportPlanWeek } = await import('@/lib/academy/weekly-report');
const { ageOn, checkAge } = await import('@/lib/join-flow/joiner');
const { isUnder21 } = await import('@/lib/athletes/injury-right');
const { ageCountsOf } = await import('@/lib/club-numbers/ages');
const { ageBand } = await import('@/lib/records/board');

const il = (s: string) => new Date(`${s}:00+02:00`);
const HOURS = [
  ['2026-12-31T18:00', '2026-12-31'], ['2026-12-31T23:50', '2026-12-31'], ['2027-01-01T00:10', '2027-01-01'], ['2027-01-01T08:00', '2027-01-01'],
  ['2027-01-02T21:00', '2027-01-02'], ['2027-01-03T09:00', '2027-01-03'], ['2027-01-04T00:30', '2027-01-04'],
] as const;
const run = (id: string, start: string, km: number, sec = km * 300) => ({ id, athlete_id: 'a', activity_type: 'running', start_time: start, distance: km * 1000, duration: sec });
/** Thursday night, a run just after midnight, and Friday's practice. */
const RUNS = [run('dec', '2026-12-31T23:10:00', 10), run('night', '2027-01-01T00:05:00', 5), run('fri', '2027-01-01T06:00:00', 12)];

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('tables by month and by year', () => {
  it.each(HOURS)('%s: the month and the year are those of the day in Israel', (at, today) => {
    const now = il(at);
    const month = today.slice(0, 7);
    expect(israelToday(now)).toBe(today);
    expect(currentPeriod(now)).toEqual({ year: Number(today.slice(0, 4)), month, today });
    expect(israelMonthRange(now)).toMatchObject(month === '2026-12' ? { start: '2026-12-01', endExclusive: '2027-01-01', end: '2026-12-31', daysLeft: 0 } : { start: '2027-01-01', endExclusive: '2027-02-01', end: '2027-01-31' });
    const km = month === '2026-12' ? 10 : 17;
    expect(periodTotalsByAthlete(RUNS, { month }).get('a')!.meters).toBe(km * 1000);
    const r = israelMonthRange(now);
    expect(sumPeriod(RUNS as never, ['a'], r.start, r.endExclusive).get('a')!.meters).toBe(km * 1000);
    const h = buildProfileHeadline(RUNS as never, now);
    expect([h.monthKm, h.yearKm]).toEqual([km, km]);
  });
  it('the champions of this year start empty on 1.1, and all time stays', () => {
    const row = { id: 'r', athleteId: 'a', name: 'A', avatarUrl: null, gender: 'male', pack: 1, distance: '10k' as const, seconds: 2400, raceName: null, raceDate: '2026-12-18' };
    const of = (scope: 'year' | 'all', today: string) => board([row], { distance: '10k', sex: 'men', scope, today, viewerId: 'a' });
    expect(of('year', '2026-12-31').top).toHaveLength(1);
    expect(of('year', '2027-01-01')).toEqual({ top: [], me: null });
    expect(of('all', '2027-01-01').me).toMatchObject({ rank: 1, isNew: true });
  });
  it('the best of the year: nothing on 1.1 before a run of the year, and the record itself stays', () => {
    const old = [run('r10', '2026-12-18T07:00:00', 10, 2400)];
    expect(yearBests(old as never, '2026')['10k']).toBe(2400);
    expect(yearBests(old as never, '2027')['10k']).toBeNull();
    const t = prTrend(old as never, { today: '2027-01-01' });
    expect(t.year).toBe(2027);
    expect(t.buckets.find((b) => b.key === '10k')).toMatchObject({ series: [{ month: '2027-01', bestSec: 2400 }], currentSec: 2400, improvedThisYearSec: 0 });
  });
  it('an axis over the year says which year each point is of', () => {
    expect(timelineDateParts(['2026-12-31', '2027-01-01'])).toEqual([{ day: null, month: 12, year: 2026 }, { day: null, month: 1, year: 2027 }]);
  });
  it('the badge of a full month looks at December from 1.1', () => {
    expect(previousCompletedMonthRange(il('2026-12-31T23:50')).firstDayStr).toBe('2026-11-01');
    expect(previousCompletedMonthRange(il('2027-01-01T00:10'))).toEqual({ firstDayStr: '2026-12-01', lastDayStr: '2026-12-31', nextMonthFirstStr: '2027-01-01', lastDayNum: 31 });
  });
});

describe('challenges', () => {
  const challenge = (id: string, start: string, end: string, target: number) => ({ id, badge_id: `b-${id}`, name_he: id, name_en: id, metric: 'distance_km', target_value: target, scope: 'individual', start_date: start, end_date: end, active: true });
  const world = (activities: unknown[]) => {
    state.t = {
      challenges: [challenge('dec', '2026-12-01', '2026-12-31', 10), challenge('jan', '2027-01-01', '2027-01-31', 100)],
      badges: ['dec', 'jan'].map((id) => ({ id: `b-${id}`, code: id, name_he: id, name_en: id, icon: 'x', icon_url: null, rule_type: 'challenge_completed', rule_params: {} })),
      athletes: [{ id: 'a', created_at: '2024-01-01T00:00:00Z', approved: true, group_id: null }], athlete_badges: [], athlete_activities: activities as never[], feed_items: [],
    };
    state.broken.clear(); state.missing.clear();
  };
  it('a run is counted in the challenge of its own month', () => {
    expect(computeMetricValue('distance_km', RUNS as never, '2026-12-01', '2026-12-31')).toBe(10);
    expect(computeMetricValue('distance_km', RUNS as never, '2027-01-01', '2027-01-31')).toBe(17);
  });
  it('the last run of December that arrives after midnight still finishes the December challenge, once', async () => {
    world([RUNS[0]]);
    vi.setSystemTime(il('2027-01-01T00:20'));
    expect((await checkAndAwardChallenges('a')).awarded).toEqual(['dec']);
    vi.setSystemTime(il('2027-01-01T08:00'));
    expect((await checkAndAwardChallenges('a')).awarded).toEqual([]);
    expect(state.t.athlete_badges).toHaveLength(1);
  });
  it('a run of January finishes no challenge of December, and three days later December is closed', async () => {
    world([RUNS[1], RUNS[2]]);
    vi.setSystemTime(il('2027-01-01T08:00'));
    expect((await checkAndAwardChallenges('a')).awarded).toEqual([]);
    world([RUNS[0]]);
    vi.setSystemTime(il('2027-01-03T09:00'));
    expect((await checkAndAwardChallenges('a')).awarded).toEqual([]);
  });
});

describe('birthdays and events', () => {
  const people = [{ id: 'last', name: 'L', birth_date: '1990-12-31' }, { id: 'first', name: 'F', birth_date: '1990-01-01' }];
  const race = (id: string, date: string) => ({ id, kind: 'race', name: id, date });
  it.each([['2026-12-31', 'last'], ['2027-01-01', 'first'], ['2027-01-02', null]] as const)('%s: only the birthday of the day', (today, who) => {
    const { birthdays } = buildUpcoming({ events: [], athletes: people, today });
    expect(birthdays.map((b) => [b.athleteId, b.date, b.daysAway])).toEqual(who ? [[who, today, 0]] : []);
  });
  it('the coming birthday is of the coming year, and the story of 31.12 is still found in January', () => {
    expect(upcomingBirthday('1990-01-01', '2026-12-31')).toBe('2027-01-01');
    expect(recentBirthday('1990-12-31', '2027-01-04')).toBe('2026-12-31');
    expect(yearWindow('2027-01-01')).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    expect(yearWindow('2026-12-31')).toEqual({ from: '2025-12-31', to: '2026-12-30' });
  });
  it('races are in order over the year, and the countdown is whole days', () => {
    const { races } = buildUpcoming({ events: [race('jan8', '2027-01-08'), race('jan2', '2027-01-02'), race('dec31', '2026-12-31'), race('dec30', '2026-12-30')], athletes: [], today: '2026-12-31', windowDays: 30 });
    expect(races.map((r) => [r.id, r.daysAway])).toEqual([['dec31', 0], ['jan2', 2], ['jan8', 8]]);
    expect(daysBetween('2026-12-31', '2027-01-15')).toBe(15);
    expect([isRemindable({ date: '2027-01-01' }, '2026-12-31'), isRemindable({ date: '2026-12-31' }, '2027-01-01')]).toEqual([true, false]);
  });
});

describe('stories and reports', () => {
  it('the annual story: turned off, it is closed to everybody and sends nothing', async () => {
    for (const isAdmin of [true, false]) {
      expect(decideStoryGate({ paused: false, dbError: false, state: 'off', athleteId: 'a', athleteActive: true, isTester: true, isAdmin }).allowed).toBe(false);
    }
    const notify = vi.fn(); const load = vi.fn();
    state.t = { athletes: [{ id: 'a', status: 'active' }], app_settings: [] };
    const off = { feature: 'annual', state: 'off', send_push: true, feed_post: true, generate_at: '18:00', weekday: null, annual_date: '12-31', display_days: 31, min_runs: 1 };
    const deps = { readSettings: async () => off, gateMany: async (_: string, ids: string[]) => new Set(ids), loadBirthday: load, loadAnnual: load, notify };
    for (const [at] of HOURS) expect(await runAnnualStoryPushes(db, il(at), { already: async () => false, sendOnce: async (_: string, f: () => Promise<number>) => f() } as never, deps as never)).toBe(0);
    expect(notify).not.toHaveBeenCalled(); expect(load).not.toHaveBeenCalled();
    expect([annualPeriod('2026-12-30'), annualPeriod('2026-12-31'), annualPeriod('2027-01-04')]).toEqual([null, '2026-12-31', '2026-12-31']);
  });
  it('the month of the story and of the coach is December from 1.1, against November', () => {
    expect([lastMonth(il('2026-12-31T23:50')), lastMonth(il('2027-01-01T00:10'))]).toEqual(['2026-11', '2026-12']);
    expect(monthWindow('2026-12', '2027-01-01')).toEqual({ month: '2026-12', from: '2026-12-01', through: '2026-12-31', complete: true, previous: { month: '2026-11', from: '2026-11-01', through: '2026-11-30' } });
    expect(monthWindow('2027-01', '2027-01-04').previous).toEqual({ month: '2026-12', from: '2026-12-01', through: '2026-12-04' });
  });
  it('the weekly report of the coach on Sunday 3.1 and Monday 4.1 is of 27.12 to 2.1', () => {
    for (const at of ['2027-01-03T09:00', '2027-01-04T07:00']) { vi.setSystemTime(il(at)); expect(reportPlanWeek(null)).toBe('2026-12-27'); }
    expect(kmWindowOf('2026-12-27')).toEqual({ kmWeekStart: '2026-12-28', kmWeekEnd: '2027-01-03' });
  });
  it('in the feed a run of 31.12 is "yesterday" on 1.1 and a date on 2.1', () => {
    const at = '2026-12-31T23:10:00';
    expect(['2026-12-31T23:50', '2027-01-01T00:10', '2027-01-02T09:00'].map((d) => activityDayRelation(at, il(d)))).toEqual(['today', 'yesterday', 'older']);
  });
});

/** Written down as it is, and not changed: nobody grows a year on 1.1 but whoever was born on it. */
describe('ages on 1.1', () => {
  it('18 and 21 are reached on the birthday', () => {
    expect([ageOn('2009-01-01', '2026-12-31'), ageOn('2009-01-01', '2027-01-01'), ageOn('2009-01-02', '2027-01-01')]).toEqual([17, 18, 17]);
    expect(checkAge('2009-01-01', null, il('2026-12-31T23:50'))).toEqual({ error: 'guardian-phone' });
    expect(checkAge('2009-01-01', null, il('2027-01-01T00:10'))).toEqual({ birthDate: '2009-01-01', guardianPhone: null });
    expect(['2006-01-01', '2006-01-02'].map((birth_date) => [isUnder21({ birth_date }, '2026-12-31'), isUnder21({ birth_date }, '2027-01-01')])).toEqual([[true, false], [true, true]]);
  });
  it('a birth in the year that ended is no longer a typing mistake: it is too young', () => {
    expect(checkAge('2026-05-05', null, il('2026-12-31T18:00'))).toEqual({ error: 'birth-date' });
    expect(checkAge('2026-05-05', null, il('2027-01-01T08:00'))).toEqual({ error: 'no-program' });
  });
  it('the age groups of the records go by the birthday, the ones of the club numbers by 1.1', () => {
    expect([ageBand('2002-06-01', '2026-12-31'), ageBand('2002-06-01', '2027-01-01'), ageBand('2002-01-01', '2027-01-01')]).toEqual(['18–24', '18–24', '25–34']);
    expect([ageCountsOf(['1996-06-01'], '2026-12-31'), ageCountsOf(['1996-06-01'], '2027-01-01'), ageCountsOf(['1996-06-01'], '2028-01-01')]).toEqual([[1, 0, 0, 0], [0, 1, 0, 0], [0, 1, 0, 0]]);
  });
});
