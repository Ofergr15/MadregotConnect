// @vitest-environment happy-dom
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

/** Card 103, the website: every km screen asks for the club's week, by the app's own switch `native_week_sun_sat`. Made-up data only. */
const h = vi.hoisted(() => ({ features: {} as Record<string, boolean>, asked: [] as Array<string | null>, since: [] as string[], card: null as unknown, load: null as null | (() => Promise<Record<string, boolean>>) }));
vi.mock('@/lib/features/use-feature', () => ({
  loadFeatures: async () => (h.load ? h.load() : h.features), useFeature: (k: string) => h.features[k] === true,
  useFeatureKnown: (k: string) => h.features[k] ?? null, useFeatureState: () => true, useFeatures: () => h.features,
}));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), useApi: (key: string | null) => { h.asked.push(key); return { data: key?.includes('/card') ? { card: h.card } : undefined, isLoading: !!key, mutate: () => {} }; } }));
vi.mock('@/lib/activities-client', () => ({ fetchActivities: async ({ since }: { since: string }) => { h.since.push(since); return new Response('{"activities":[]}'); } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock('@/components/ActivityFeed', () => ({ ActivityFeed: () => null }));
vi.mock('@/components/ManualActivitySheet', () => ({ ManualActivitySheet: () => null }));
vi.mock('@/components/profile/ProfileActivityFeed', () => ({ ProfileActivityFeed: () => null }));
import ActivitiesPage from '@/app/(app)/dashboard/activities/page';
import MyWeekPage from '@/app/(app)/dashboard/my-week/page';
import { LeaderboardsScreen } from '@/components/LeaderboardsScreen';
import { StatisticsScreen } from '@/components/StatisticsScreen';
import { VolumeHistory } from '@/components/VolumeHistory';
import { WeekSummaryCard } from '@/components/week-story/WeekSummaryCard';
import { cleanWeekParam, nextWeek } from '@/lib/week-story/web-card';
import { resetWeekPlan, useWeekPlan, WEEK_ANSWER_MS, weekPlanUrl } from '@/lib/week-choice-client';

const show = (el: React.ReactNode) => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{el}</NextIntlClientProvider>);
const card = { weekStart: '2026-12-13', weekEnd: '2026-12-19', km: 10, runs: 1, seconds: 3000, paceSeconds: 300, lastWeekKm: null, dayKm: [10, 0, 0, 0, 0, 0, 0], vsPlan: null, best: {}, group: null, trend: {}, highlight: {} };
beforeEach(() => { h.features = { native_week_sun_sat: true }; h.asked = []; h.since = []; h.card = null; h.load = null; resetWeekPlan(); localStorage.clear(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('the address: on, off, not known yet, nothing to ask', () => {
  expect(weekPlanUrl('/a', true)).toBe('/a?week=plan');
  expect(weekPlanUrl('/a?x=1', true)).toBe('/a?x=1&week=plan');
  expect(weekPlanUrl('/a?x=1', false)).toBe('/a?x=1');
  expect(weekPlanUrl('/a', null)).toBeNull();
  expect(weekPlanUrl(null, true)).toBeNull();
});

it('the switch: waits for the answer once, and a failed read is the Monday week and is asked again', async () => {
  h.features = {};
  const first = renderHook(() => useWeekPlan());
  expect(first.result.current).toBeNull();
  await waitFor(() => expect(first.result.current).toBe(false));
  h.features = { native_week_sun_sat: true };
  const second = renderHook(() => useWeekPlan());
  expect(second.result.current).toBeNull();
  await waitFor(() => expect(second.result.current).toBe(true));
  expect(renderHook(() => useWeekPlan()).result.current).toBe(true);
});

it('no answer from the switches: the Monday week after five seconds, for this screen only', async () => {
  vi.useFakeTimers();
  let answer: (f: Record<string, boolean>) => void = () => undefined;
  h.load = () => new Promise((resolve) => { answer = resolve; });
  const first = renderHook(() => useWeekPlan());
  await act(() => vi.advanceTimersByTimeAsync(WEEK_ANSWER_MS - 1));
  expect(first.result.current).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(first.result.current).toBe(false);
  // Not kept: a screen opened now waits for the answer itself.
  const second = renderHook(() => useWeekPlan());
  expect(second.result.current).toBeNull();
  second.unmount();
  // The answer comes late: the numbers already on the first screen do not change week, the next screen has it at once.
  h.load = () => new Promise((resolve) => { answer = resolve; });
  resetWeekPlan();
  const third = renderHook(() => useWeekPlan());
  await act(() => vi.advanceTimersByTimeAsync(WEEK_ANSWER_MS));
  await act(async () => { answer({ native_week_sun_sat: true }); await vi.advanceTimersByTimeAsync(0); });
  expect(third.result.current).toBe(false);
  expect(renderHook(() => useWeekPlan()).result.current).toBe(true);
  // An answer in time leaves no timer behind.
  expect(vi.getTimerCount()).toBe(0);
});

it.each([
  ['the boards', () => <LeaderboardsScreen athleteId="me" groupId={null} />, '/api/groups/leaderboard'],
  ['the statistics', () => <StatisticsScreen athleteId="me" athleteName="Dana" />, '/api/athletes/summary?athleteId=me'],
  ['the km by week', () => <VolumeHistory athleteId="me" />, '/api/athletes/volume-history?athleteId=me&weeks=12'],
])('%s: asks once, for the Sunday week, and never for the Monday one', async (_n, el, url) => {
  show(el());
  await waitFor(() => expect(h.asked).toContain(weekPlanUrl(url, true)));
  expect(h.asked).not.toContain(url);
  cleanup(); resetWeekPlan(); h.asked = []; h.features = { other: true };
  show(el());
  await waitFor(() => expect(h.asked).toContain(url));
  expect(h.asked.join()).not.toContain('week=plan');
});

it.each([
  ['Saturday 23:30', '2026-12-19T21:30:00Z', '2026-12-13', '2026-12-14'],
  ['Sunday 00:30', '2026-12-19T22:30:00Z', '2026-12-20', '2026-12-14'],
  ['Monday 00:30', '2026-12-20T22:30:00Z', '2026-12-20', '2026-12-21'],
  ['Sunday 00:30 after the clocks went forward', '2026-03-28T21:30:00Z', '2026-03-29', '2026-03-23'],
  ['Sunday 00:30, the night the clocks go back', '2026-10-24T21:30:00Z', '2026-10-25', '2026-10-19'],
])('the activities screen at %s in Israel', async (_n, now, sunday, monday) => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(now));
  localStorage.setItem('athlete_id', 'me');
  show(<ActivitiesPage />);
  await waitFor(() => expect(h.since).toEqual([sunday]));
  cleanup(); resetWeekPlan(); h.since = []; h.features = { other: true };
  show(<ActivitiesPage />);
  await waitFor(() => expect(h.since).toEqual([monday]));
});

it('my week: the card, and the bars under their own days', async () => {
  h.card = card;
  const p = show(<MyWeekPage />);
  await waitFor(() => expect(h.asked).toContain('/api/week-story/card?week=plan'));
  expect(p.getByLabelText('ק״מ לפי יום, מראשון עד שבת').textContent).toMatch(/^א׳10/);
  cleanup();
  const monday = show(<WeekSummaryCard card={{ ...card, weekStart: '2026-12-14', weekEnd: '2026-12-20' } as never} />);
  expect(monday.getByLabelText('ק״מ לפי יום, משני עד ראשון').textContent).toMatch(/^ב׳10/);
});

it('my week: the weeks an address may name', () => {
  expect(cleanWeekParam('2026-12-13', '2026-12-21', 0)).toBe('2026-12-13');
  expect(cleanWeekParam('2026-12-14', '2026-12-21', 0)).toBe('2026-12-13'); // saved while the weeks began on Monday
  expect(cleanWeekParam('2026-12-15', '2026-12-21', 0)).toBeNull();
  expect(cleanWeekParam('2026-12-27', '2026-12-21', 0)).toBeNull();
  expect(nextWeek('2026-12-13', '2026-12-19', 0)).toBeNull(); // Saturday
  expect(nextWeek('2026-12-13', '2026-12-20', 0)).toBe('2026-12-20'); // Sunday
  expect(nextWeek('2026-10-18', '2026-10-25', 0)).toBe('2026-10-25'); // across the clock change
});
