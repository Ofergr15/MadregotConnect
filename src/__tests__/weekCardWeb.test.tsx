// @vitest-environment happy-dom
/**
 * Web weekly summary (task 247): the week arithmetic on the ACTIVITY week (Monday–Sunday), the
 * number formats, and the card painted from the same GET /api/week-story/card the app reads.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import {
  cleanWeekParam, dayBars, durationLabel, kmLabel, mondayOf, nextWeek, paceLabel, planPct, prevWeek, signedPct, vsLastWeekPct, type WeekCard,
} from '@/lib/week-story/web-card';

let flags: Record<string, boolean> = {};
let apiKey: string | null = null;
let answer: unknown;
vi.mock('@/lib/features/use-feature', () => ({ useFeatureState: (k: string) => flags[k] === true }));
// Monday weeks here, as with the switch off; the club's Sunday week is in weekSundayWeb.test.tsx.
vi.mock('@/lib/week-choice-client', async (orig) => ({ ...(await orig<object>()), useWeekPlan: () => false }));
vi.mock('@/lib/api', () => ({
  useApi: (key: string | null) => { apiKey = key; return { data: key ? answer : undefined, error: undefined, isLoading: false, isStale: false, mutate: vi.fn() }; },
}));
let search = new URLSearchParams();
vi.mock('next/navigation', () => ({ useSearchParams: () => search }));

import { WeekSummaryCard } from '@/components/week-story/WeekSummaryCard';
import MyWeekPage from '@/app/(app)/dashboard/my-week/page';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; flags = {}; search = new URLSearchParams(); });

const card: WeekCard = {
  v: 1, weekStart: '2026-11-16', weekEnd: '2026-11-22', km: 41.1, runs: 3, seconds: 13700, paceSeconds: 332.6,
  dayKm: [8, 12, 0, 0, 21.1, 0, 0], lastWeekKm: 30,
  vsPlan: { planWeek: '2026-11-15', share: 0.91, sessionsDone: 3, sessionsPlanned: 4, missed: [{ dayOfWeek: 6, plannedKm: 4 }], plannedKm: null, ranKm: null },
  best: { longestRun: { day: '2026-11-20', km: 21.1 }, fastestKm: { day: '2026-11-17', seconds: 280 }, dayStreak: 2, weekStreak: 9 },
  group: { groupId: 'g2', name: 'Group 2', runners: 4, avgKm: 32.8, medianKm: 35.6, myKm: 41.1, myRank: 1, vsAvgPct: 25 },
  trend: { avg4Km: 7.5, deltaPct: 448, direction: 'up' },
  highlight: { kind: 'fullPlan', text: 'שבוע מלא', biggestInWeeks: 0 },
};

async function mount(node: React.ReactNode) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>); });
  return host;
}

describe('activity-week arithmetic', () => {
  it('the Monday of a day; Sunday belongs to the week that started six days before', () => {
    expect(mondayOf('2026-11-22')).toBe('2026-11-16'); // Sunday
    expect(mondayOf('2026-11-16')).toBe('2026-11-16');
    expect(mondayOf('2026-11-21')).toBe('2026-11-16');
    expect(mondayOf('2027-01-01')).toBe('2026-12-28'); // across New Year
  });
  it('?week= must be a real, not-future Monday', () => {
    expect(cleanWeekParam('2026-11-16', '2026-11-28')).toBe('2026-11-16');
    expect(cleanWeekParam('2026-11-15', '2026-11-28')).toBeNull(); // a Sunday (the plan-week key)
    expect(cleanWeekParam('2026-02-30', '2026-11-28')).toBeNull();
    expect(cleanWeekParam('2026-11-30', '2026-11-28')).toBeNull();
    expect(cleanWeekParam('x', '2026-11-28')).toBeNull();
  });
  it('steps a week, never past the current one', () => {
    expect(prevWeek('2026-11-16')).toBe('2026-11-09');
    expect(nextWeek('2026-11-16', '2026-11-28')).toBe('2026-11-23');
    expect(nextWeek('2026-11-23', '2026-11-28')).toBeNull();
    expect(nextWeek('2026-03-23', '2026-03-30')).toBe('2026-03-30'); // across the DST switch (27.3)
  });
});

describe('formats', () => {
  it('pace rounds before splitting (never 5:60); km one decimal', () => {
    expect(paceLabel(359.6)).toBe('6:00');
    expect(paceLabel(332.6)).toBe('5:33');
    expect(paceLabel(null)).toBe('');
    expect(kmLabel(41.06)).toBe('41.1');
    expect(kmLabel(30)).toBe('30');
    expect(durationLabel(13700)).toBe('3:48:20');
    expect(durationLabel(2900)).toBe('48:20');
  });
  it('plan share capped at 150%, bars relative to the biggest day, signed vs last week', () => {
    expect(planPct(2)).toBe(150);
    expect(planPct(0.91)).toBe(91);
    expect(dayBars([0, 10, 5])).toEqual([0, 1, 0.5, 0, 0, 0, 0]);
    expect(dayBars([])).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(vsLastWeekPct(41.1, 30)).toBe(37);
    expect(vsLastWeekPct(10, null)).toBeNull();
    expect(signedPct(-8)).toBe('−8%');
    expect(signedPct(12)).toBe('+12%');
  });
});

describe('the card', () => {
  it('shows km, plan, best of the week, the pack in aggregates and the trend', async () => {
    const host = await mount(<WeekSummaryCard card={card} />);
    expect(host.querySelector('[data-testid="week-km"]')?.textContent).toContain('41.1');
    expect(host.textContent).toContain('3 ריצות');
    expect(host.textContent).toContain('5:33');
    expect(host.querySelector('[data-testid="week-plan"]')?.textContent).toContain('91%');
    expect(host.textContent).toContain('3 מתוך 4');
    expect(host.textContent).toContain(he.weekCard.weekStreakMany);
    const pack = host.querySelector('[data-testid="week-group"]')?.textContent ?? '';
    expect(pack).toContain('32.8');
    expect(pack).toContain('מקום 1 מתוך 4');
    expect(host.querySelector('[data-testid="week-trend"]')).not.toBeNull();
    // Day bars Monday first: 7 of them, labelled ב׳ first and א׳ last.
    const days = [...host.querySelectorAll('ol li small')].map((s) => s.textContent);
    expect(days).toEqual(['ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳', 'א׳']);
  });

  it('no plan, no group, no trend: those sections are simply absent', async () => {
    const host = await mount(<WeekSummaryCard card={{ ...card, vsPlan: null, group: null, trend: { avg4Km: null, deltaPct: null, direction: null } }} />);
    expect(host.querySelector('[data-testid="week-plan"]')).toBeNull();
    expect(host.querySelector('[data-testid="week-group"]')).toBeNull();
    expect(host.querySelector('[data-testid="week-trend"]')).toBeNull();
  });
});

describe('/dashboard/my-week', () => {
  it('closed while week_summary is off — no read at all', async () => {
    const host = await mount(<MyWeekPage />);
    expect(apiKey).toBeNull();
    expect(host.textContent).toContain(he.weekCard.off);
  });
  it('reads the card for the asked Monday; a Sunday key falls back to the default week', async () => {
    flags = { week_summary: true };
    answer = { card };
    search = new URLSearchParams('week=2026-11-16');
    let host = await mount(<MyWeekPage />);
    expect(apiKey).toBe('/api/week-story/card?weekStart=2026-11-16');
    expect(host.querySelector('a[href="?week=2026-11-09"]')).not.toBeNull();
    act(() => root?.unmount());
    search = new URLSearchParams('week=2026-11-15');
    answer = { card: null };
    host = await mount(<MyWeekPage />);
    expect(apiKey).toBe('/api/week-story/card');
    expect(host.textContent).toContain(he.weekCard.empty);
  });
});
