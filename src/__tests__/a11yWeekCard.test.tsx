// @vitest-environment happy-dom
/** Task 262 — the web weekly summary (#340) for a keyboard / screen-reader user: axe + keyboard pass. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import type { WeekCard } from '@/lib/week-story/web-card';
import { axeIssues, keyboardIssues } from './helpers/a11y';

let flags: Record<string, boolean> = {};
let apiKey: string | null = null;
let answer: unknown;
vi.mock('@/lib/features/use-feature', () => ({ useFeatureState: (k: string) => flags[k] === true }));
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

describe('the week card and /dashboard/my-week — axe + keyboard', () => {
  it('the card: clean, and every day bar says its km (not only a hover title)', async () => {
    const host = await mount(<WeekSummaryCard card={card} />);
    expect(await axeIssues(host)).toEqual([]);
    expect(keyboardIssues(host)).toEqual([]);
    const days = [...host.querySelectorAll('ol li')].map((li) => li.querySelector('.sr-only')?.textContent);
    expect(days).toHaveLength(7);
    expect(days[0]).toContain('8');
    expect(days[4]).toContain('21.1');
  });

  it('the page: week arrows are named links', async () => {
    flags = { week_summary: true };
    answer = { card };
    search = new URLSearchParams('week=2026-11-16');
    const host = await mount(<MyWeekPage />);
    expect(await axeIssues(host)).toEqual([]);
    expect(keyboardIssues(host)).toEqual([]);
    expect(host.querySelector('a[href="?week=2026-11-09"]')?.getAttribute('aria-label')).toBeTruthy();
  });
});
