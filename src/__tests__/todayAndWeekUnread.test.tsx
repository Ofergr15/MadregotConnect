// @vitest-environment happy-dom
// The runner's today and week: what was not read is said with a retry, never a skeleton for good; a run that was not
// read is said, so the day does not look as if it was not run. Synthetic data only.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ byKey: {} as Record<string, { data?: unknown; error?: unknown }>, retried: [] as string[] }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  apiHeaders: async () => ({}),
  useApi: (k: string | null) => {
    const hit = k ? Object.keys(h.byKey).find((p) => k.startsWith(p)) : undefined;
    return { data: undefined, error: undefined, ...(hit ? h.byKey[hit] : {}), mutate: async () => { h.retried.push(hit ?? k!); } };
  },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
const { TodayCards } = await import('@/components/home/TodayHome');
const { WeekTab } = await import('@/components/week/WeekTab');

const STATS = '/api/athletes/me/stats', WEEK = '/api/plans/week?weekStart=2026-12-20', RUNS = '/api/activities?';
const FAILED = { error: new Error('500') };
const none = () => Array.from({ length: 7 }, () => []);
const stats = { data: { planWeek: { weekStart: '2026-12-20', today: 2, km: 0, runs: 0, seconds: 0, days: Array(7).fill(0), dayRuns: none(), lastWeekSoFar: 0, lastDays: Array(7).fill(0), lastDayRuns: none(), weeks: [], avgKm: 0 } } };
const show = async (el: React.ReactElement) => { await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{el}</NextIntlClientProvider>); }); };
const text = () => document.body.textContent!;
const retry = async () => { await act(async () => { fireEvent.click(Array.from(document.querySelectorAll('button')).find((b) => b.textContent === he.loadError.retry)!); }); };
const skeleton = () => document.querySelector('.animate-pulse');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-22T10:00:00+02:00'));
  h.retried = []; h.byKey = { [STATS]: stats, [WEEK]: { data: { hasPlan: true, sessions: [], dailyDistances: [], lane: 2 } }, [RUNS]: { data: { activities: [] } } };
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe.each([['today', () => <TodayCards athleteId="me" />], ['the week', () => <WeekTab athleteId="me" />]] as const)('%s', (_n, el) => {
  it('the numbers were not read: said with a retry, no skeleton', async () => {
    h.byKey[STATS] = FAILED;
    await show(el());
    expect(text()).toContain(he.loadError.title);
    expect(skeleton()).toBeNull();
    await retry();
    expect(h.retried).toEqual([STATS]);
  });
  it('still being read: the skeleton, nothing failed', async () => {
    delete h.byKey[STATS];
    await show(el());
    expect(skeleton()).not.toBeNull();
    expect(text()).not.toContain(he.loadError.title);
  });
  it('a failed refresh keeps what was read', async () => {
    h.byKey[STATS] = { ...stats, ...FAILED };
    await show(el());
    expect(text()).not.toContain(he.loadError.title);
    expect(text().length).toBeGreaterThan(10);
  });
});

describe("the week", () => {
  const REST = he.weekTab.rest;
  it("the plan is still being read: neither \"no plan\" nor seven days of rest", async () => {
    delete h.byKey[WEEK];
    await show(<WeekTab athleteId="me" />);
    expect(text()).not.toContain(he.weekTab.noPlan);
    expect(text()).not.toContain(REST);
  });
  it("the plan was not read, or there is none: no day is called a day of rest", async () => {
    h.byKey[WEEK] = FAILED;
    await show(<WeekTab athleteId="me" />);
    expect(text()).not.toContain(REST);
    cleanup();
    h.byKey[WEEK] = { data: { hasPlan: false, sessions: [], dailyDistances: [] } };
    await show(<WeekTab athleteId="me" />);
    expect(text()).toContain(he.weekTab.noPlan);
    expect(text()).not.toContain(REST);
  });
  it("a week of one-day sessions alone has no plan that says rest", async () => {
    h.byKey[WEEK] = { data: { hasPlan: true, hasClubPlan: false, sessions: [], dailyDistances: [], lane: null } };
    await show(<WeekTab athleteId="me" />);
    expect(text()).not.toContain(REST);
  });
  it("a day with no workout in a plan that was read is a day of rest", async () => {
    await show(<WeekTab athleteId="me" />);
    expect(text()).toContain(REST);
  });
});

describe("today", () => {
  const easy = { dayOfWeek: 2, key: 'k', name: 'קל', type: 'easy', kind: 'single', optional: false, kmMin: 10, kmMax: 10, durationSec: 0,
    steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 10000, targetType: 'pace', targetPaceMinPerKm: 240, targetPaceMaxPerKm: 240, group2Pace: { min: 260, max: 260 }, group3Pace: { min: 300, max: 300 } }] };
  it("no pack: today's workout is there, and no pack's pace is called theirs", async () => {
    h.byKey[WEEK] = { data: { hasPlan: true, sessions: [easy], dailyDistances: [], lane: null } };
    await show(<TodayCards athleteId="me" />);
    expect(text()).toContain(he.todayHome.details);
    expect(text()).not.toContain(he.todayHome.packPace);
  });
  it("in pack 2: its pace, as before", async () => {
    h.byKey[WEEK] = { data: { hasPlan: true, sessions: [easy], dailyDistances: [], lane: 2 } };
    await show(<TodayCards athleteId="me" />);
    expect(text()).toContain(he.todayHome.packPace);
    expect(text()).toContain('4:20');
  });
  it("a week of one-day sessions alone: today is not a rest day, the plan is not up yet", async () => {
    h.byKey[WEEK] = { data: { hasPlan: true, hasClubPlan: false, sessions: [{ ...easy, dayOfWeek: 5 }], dailyDistances: [], lane: 2 } };
    await show(<TodayCards athleteId="me" />);
    expect(text()).toContain(he.todayHome.noPlanTitle);
    expect(text()).not.toContain(he.todayHome.restTitle);
  });
  it("a week that is out, the club's or the runner's own: an empty day is a day with no workout", async () => {
    h.byKey[WEEK] = { data: { hasPlan: true, hasClubPlan: true, sessions: [{ ...easy, dayOfWeek: 5 }], dailyDistances: [], lane: 2 } };
    await show(<TodayCards athleteId="me" />);
    expect(text()).toContain(he.todayHome.restTitle);
  });
  it('the runs were not read: said beside the day, with a retry', async () => {
    h.byKey[RUNS] = FAILED;
    await show(<TodayCards athleteId="me" />);
    expect(text()).toContain(he.loadError.partial);
    expect(text()).toContain(he.todayHome.restTitle); // the plan was read and stays
    await retry();
    expect(h.retried).toEqual([RUNS]);
  });
  it('the runs were read: the run is there, no note', async () => {
    h.byKey[RUNS] = { data: { activities: [{ id: 'r1', garmin_activity_id: null, start_time: '2026-12-22T06:30:00', distance: 8000, duration: 2700, average_hr: null, perceived_feel: null, perceived_rpe: null }] } };
    await show(<TodayCards athleteId="me" />);
    expect(text()).toContain(he.todayHome.done);
    expect(text()).not.toContain(he.loadError.partial);
  });
  it('the plan was not read: the same words as before, now with a retry', async () => {
    h.byKey[WEEK] = FAILED;
    await show(<TodayCards athleteId="me" />);
    expect(text()).toContain(he.trainee.week.error);
    await retry();
    expect(h.retried).toEqual([WEEK]);
  });
});
