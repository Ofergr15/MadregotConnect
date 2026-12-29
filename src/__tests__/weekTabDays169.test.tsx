// @vitest-environment happy-dom
// The website's week with the days that are not one plain run: two workouts, one that is optional, strength, a rest, a race.
// The week is the server's own (buildWeekBreakdown), in Hebrew and in English. Synthetic data only.
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { buildWeekBreakdown } from '@/lib/plans/workout-parsing';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';

const h = vi.hoisted(() => ({ byKey: {} as Record<string, { data?: unknown }> }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()), apiHeaders: async () => ({}),
  useApi: (k: string | null) => { const hit = k ? Object.keys(h.byKey).find((p) => k.startsWith(p)) : undefined; return { data: undefined, error: undefined, ...(hit ? h.byKey[hit] : {}), mutate: async () => {} }; },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
const { WeekTab } = await import('@/components/week/WeekTab');
const { TomorrowCard } = await import('@/components/home/TomorrowCard');
const { TodayCards } = await import('@/components/home/TodayHome');

const WEEK = '2026-12-27';
const km = (n: number) => [{ order: 1, type: 'active', durationType: 'distance', durationValue: n * 1000, targetType: 'no_target' }];
const plan = { workouts: [
  { dayOfWeek: 0, name: 'מנוחה', steps: [] },
  { dayOfWeek: 2, name: 'בוקר - ריצה קלה', steps: km(8) },
  { dayOfWeek: 2, name: 'ערב - אופציה', steps: km(5) },
  { dayOfWeek: 3, name: 'אימון כוח', steps: [] },
  { dayOfWeek: 4, name: 'ריצה', steps: km(10), distanceMinKm: 10, distanceMaxKm: 12 },
  { dayOfWeek: 5, name: 'מרוץ השנה החדשה', steps: km(10) },
] };
const none = () => Array.from({ length: 7 }, () => []);
const stats = { data: { planWeek: { weekStart: WEEK, today: 2, km: 0, runs: 0, seconds: 0, days: Array(7).fill(0), dayRuns: none(), lastWeekSoFar: 0, lastDays: Array(7).fill(0), lastDayRuns: none(), weeks: [], avgKm: 0 } } };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-29T07:00:00+02:00') });
  h.byKey = { '/api/athletes/me/stats': stats, [`/api/plans/week?weekStart=${WEEK}`]: { data: { hasPlan: true, hasClubPlan: true, lane: 1, ...buildWeekBreakdown(normalizeParsedWorkouts(plan as never) as never) } }, '/api/activities?': { data: { activities: [] } } };
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe.each([['he', he], ['en', en]] as const)('%s', (locale, messages) => {
  const show = async (el: React.ReactElement) => { await act(async () => { render(<NextIntlClientProvider locale={locale} messages={messages as never} timeZone="Asia/Jerusalem">{el}</NextIntlClientProvider>); }); };
  const w = messages.weekTab;
  /** The seven days, by their date. */
  const day = (date: string) => Array.from(document.querySelectorAll('section > div')).find((d) => d.querySelector('.ps-8') && Array.from(d.querySelectorAll('bdi')).some((b) => b.textContent === date))!;
  it('two workouts on a day: both, in their order, each named by its part of the day, and only the optional one is called so', async () => {
    await show(<WeekTab athleteId="me" />);
    const rows = Array.from(day('29.12').querySelectorAll('button')).map((b) => b.textContent!);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain(w.morning); expect(rows[0]).toContain('8'); expect(rows[0]).not.toContain(w.optional);
    expect(rows[1]).toContain(w.evening); expect(rows[1]).toContain('5'); expect(rows[1]).toContain(w.optional);
  });
  it('stands in the direction of the page\'s language, so English reads "18.8 km"', async () => {
    await show(<WeekTab athleteId="me" />);
    expect(document.querySelector('section')!.closest('[dir]')!.getAttribute('dir')).toBe(locale === 'he' ? 'rtl' : 'ltr');
  });
  it('strength is shown by its name and is not a rest; a rest is a rest, and only there', async () => {
    await show(<WeekTab athleteId="me" />);
    expect(day('30.12').textContent).toContain('אימון כוח');
    expect(day('30.12').textContent).not.toContain(w.rest);
    expect(day('27.12').textContent).toMatch(new RegExp(`${w.rest}|מנוחה`));
    expect(day('27.12').querySelectorAll('button').length).toBeLessThanOrEqual(1);
  });
  it('a range of km is read from left to right, and the race is on 1.1', async () => {
    await show(<WeekTab athleteId="me" />);
    expect(Array.from(day('31.12').querySelectorAll('bdi[dir="ltr"]')).map((b) => b.textContent)).toContain('10–12');
    expect(day('1.1').textContent).toContain('10');
    // It says that it is a race; no other run gets its name beside it.
    expect(day('1.1').textContent).toContain('מרוץ השנה החדשה');
    expect(day('31.12').textContent).not.toContain('ריצה');
  });
  it('the card about tomorrow has the second workout too, and says that it is optional', async () => {
    const two = buildWeekBreakdown(normalizeParsedWorkouts(plan as never) as never).sessions.filter((s) => s.dayOfWeek === 2);
    const card = (sessions: typeof two) => show(<TomorrowCard date="2026-12-29" weekStart={WEEK} dayOfWeek={2} sessions={sessions} lane={1} packIndex={0} time="18:00" />);
    await card(two);
    expect(document.body.textContent).toMatch(new RegExp(`\\+ ${w.evening} · 5[^+]*${w.optional}`));
    cleanup();
    await card(two.slice(0, 1));
    expect(document.body.textContent).not.toContain('+ ');
  });
  it('home, in the morning of the day with two: the first of them, and no text is missing', async () => {
    await show(<TodayCards athleteId="me" />);
    const text = document.body.textContent!;
    expect(text).toContain('8');
    expect(text).not.toMatch(/weekTab\.|todayHome\.|undefined|NaN/);
  });
});
