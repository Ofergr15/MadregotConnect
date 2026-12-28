// @vitest-environment happy-dom
// The academy trainee's home and month: a run with no workout is a row and is in the km; next week opens on Saturday at 20:00; another week waits in its own part only.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

let answer: (key: string) => object = () => ({});
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), useApi: (key: string | null) => ({ data: undefined, isLoading: false, mutate: async () => undefined, ...(key ? answer(key) : {}) }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => '/dashboard/academy' }));
import { AcademyMyView } from '@/components/academy/AcademyMyView';
import { MonthBoard } from '@/components/trainee/MonthBoard';
import { weekRanM } from '@/lib/academy/both-workouts';

const show = (node: ReactNode) => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>);
const HOME = {
  isMember: true, weekStart: '2026-12-20', athlete: { athleteId: 'a1', name: 'Test Runner', avatarUrl: null, hasWatch: true },
  km: { weeks: [{ weekStart: '2026-12-20', km: 7.3 }], plannedKm: 0, avgKm: null },
  week: { plannedCount: 0, completedCount: 0, workouts: [], unplanned: [{ activityId: '77', date: '2026-12-22', distanceM: 7300 }] },
};
const at = (iso: string) => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(iso)); };
beforeEach(() => { answer = (key) => (key.startsWith('/api/academy/me') ? { data: HOME } : {}); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('the home', () => {
  it('a run with no workout: its row, and its km', () => {
    at('2026-12-23T10:00:00Z');
    show(<AcademyMyView athleteId="a1" />);
    expect(document.querySelector('a[href="/dashboard/activities/77"]')!.textContent).toContain('7.3');
    expect(screen.getByRole('button', { name: he.academy.nextWeek }).hasAttribute('disabled')).toBe(true);
  });
  it('Saturday 20:00: next week is the one shown, the week before is one tap away', () => {
    at('2026-12-26T18:30:00Z');
    const asked: string[] = [];
    answer = (key) => { asked.push(key); return key.startsWith('/api/academy/me') ? { data: HOME, isLoading: !key.includes('2026-12-20') } : {}; };
    show(<AcademyMyView athleteId="a1" />);
    expect(asked.some((k) => k.includes('weekStart=2026-12-27'))).toBe(true);
    // Waiting: the page itself stays, only the week is not there yet.
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
    expect(document.querySelector('a[href="/dashboard/activities/77"]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: he.academy.previousWeek }));
    expect(document.querySelector('a[href="/dashboard/activities/77"]')).toBeTruthy();
    expect(screen.getByRole('button', { name: he.academy.nextWeek }).hasAttribute('disabled')).toBe(false);
  });
  it('the server answered with another week than the one asked (a clock ahead): that week is the one drawn', () => {
    at('2026-12-26T18:30:00Z');
    show(<AcademyMyView athleteId="a1" />);
    expect(document.querySelector('a[href="/dashboard/activities/77"]')).toBeTruthy();
    expect(document.querySelector('a[href="/dashboard/academy/week?weekStart=2026-12-20"]')).toBeTruthy();
    expect(document.querySelector('a[href*="weekStart=2026-12-27"]')).toBeNull();
    expect(screen.getByRole('button', { name: he.academy.nextWeek }).hasAttribute('disabled')).toBe(true);
  });
  it('another person\'s kept home is not shown', () => {
    at('2026-12-23T10:00:00Z');
    answer = (key) => (key.startsWith('/api/academy/me') ? { data: HOME, isLoading: true } : {});
    show(<AcademyMyView athleteId="b2" />);
    expect(document.querySelector('a[href="/dashboard/activities/77"]')).toBeNull();
  });
});

it('the month: a day with only a run opens', () => {
  const onOpenDay = vi.fn();
  answer = (key) => (key.startsWith('/api/academy/month') ? { data: { month: '2026-12', today: '2026-12-23', days: [{ date: '2026-12-22', color: null, race: false, today: false, ran: true }], summary: { planned: 0, done: 0, km: 7 } } } : {});
  show(<MonthBoard athleteId="a1" onView={() => {}} onOpenDay={onOpenDay} />);
  // Marked: a bar under its number, and its name says what the run is.
  const day = document.querySelector('.grid button')!;
  expect(day.querySelector('i')).toBeTruthy();
  expect(day.getAttribute('aria-label')).toContain(he.execution.unplannedTitle);
  fireEvent.click(day);
  expect(onOpenDay).toHaveBeenCalledWith('2026-12-22');
});

it('the week\'s km: every run once, also when the answer has no list of them', () => {
  const day = { date: '2026-12-22', actualM: 5000, sameDay: [{ actualM: 3000 }] };
  expect(weekRanM({ workouts: [day], unplanned: [{ distanceM: 3000 }, { distanceM: 2000 }] })).toBe(10000);
  expect(weekRanM({ workouts: [{ ...day, sameDay: [] }] })).toBe(5000);
  expect(weekRanM(undefined)).toBe(0);
});
