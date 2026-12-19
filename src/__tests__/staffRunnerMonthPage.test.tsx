// @vitest-environment happy-dom
/**
 * TP §2 rank 3 (F-09) web screen — כלי צוות ← לוח חודשי של רץ, over
 * GET /api/coach/athlete/[id]/month. Pins: nothing is fetched while `coach_runner_month`
 * is off (and a 404 reads as "not open"); Sunday-first weeks with the grid's colours;
 * the per-week planned / done / sessions line; the month line's colour counts; a 403 shows
 * no runner; and the pure view helpers.
 */
import { cleanup, fireEvent, render as rtlRender } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { cellTone, km, monthErrorKey, monthKey, plannedSoFar, summaryChips, type MonthCell, type RunnerMonthPayload } from '@/lib/coach/runner-month-view';

const h = vi.hoisted(() => ({
  byKey: {} as Record<string, { data?: unknown; error?: unknown; isLoading?: boolean }>,
  keys: [] as Array<string | null>,
  flag: true as boolean | null,
}));
vi.mock('@/lib/api', () => ({
  useApi: (k: string | null) => { h.keys.push(k); return (k && (h.byKey[k] ?? h.byKey['*'])) || {}; },
  apiHeaders: async () => ({ Authorization: 'Bearer t' }),
}));
vi.mock('@/lib/features/use-feature', () => ({ useFeature: () => h.flag === true, useFeatureState: () => h.flag }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: RUNNER }) }));
vi.mock('next/link', () => ({ default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }));

const RUNNER = '11111111-1111-4111-8111-111111111111';
const { default: RunnerMonthPage } = await import('@/app/(app)/dashboard/staff/runner-month/[id]/page');
afterEach(() => { cleanup(); h.byKey = {}; h.keys = []; h.flag = true; });
const render = (el: React.ReactElement, locale: 'he' | 'en' = 'he') =>
  rtlRender(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{el}</NextIntlClientProvider>);

const cell = (date: string, over: Partial<MonthCell> = {}): MonthCell => ({
  date, kind: 'rest', color: null, caret: null, pct: null, measure: null, name: null, optional: false,
  plannedKm: null, doneKm: null, inMonth: date.startsWith('2026-12'), today: false, ...over,
});
const week = (sunday: string, days: MonthCell[], over: Partial<RunnerMonthPayload['weeks'][number]> = {}) =>
  ({ week: sunday, days, plannedKm: 0, doneKm: 0, sessions: 0, done: 0, ...over });
const daysOf = (sunday: string) => Array.from({ length: 7 }, (_, i) => {
  const d = new Date(`${sunday}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + i);
  return d.toISOString().slice(0, 10);
});

const w1 = daysOf('2026-11-29').map((d) => cell(d));
w1[2] = cell('2026-12-01', { kind: 'planned', color: 'green', pct: 100, measure: 'distance', name: 'Easy 10', plannedKm: 10, doneKm: 10.2 });
w1[4] = cell('2026-12-03', { kind: 'planned', color: 'red', name: 'Intervals', plannedKm: 12 });
w1[5] = cell('2026-12-04', { kind: 'unplanned', doneKm: 5 });
const w2 = daysOf('2026-12-06').map((d) => cell(d));
w2[0] = cell('2026-12-06', { kind: 'planned', color: 'yellow', caret: 'down', pct: 70, name: 'Long', plannedKm: 20, doneKm: 14, today: true });
w2[3] = cell('2026-12-09', { kind: 'planned', color: 'grey', name: 'Tempo', plannedKm: 8 });

const month: RunnerMonthPayload = {
  runner: { id: RUNNER, name: 'Avi Test', avatarUrl: null, pack: 'SUB 2:30', squad: 1, availability: 'active' },
  month: '2026-12', today: '2026-12-06',
  weeks: [
    week('2026-11-29', w1, { plannedKm: 22, doneKm: 15.2, sessions: 2, done: 1 }),
    week('2026-12-06', w2, { plannedKm: 28, doneKm: 14, sessions: 2, done: 1 }),
  ],
  summary: { green: 1, yellow: 1, orange: 0, red: 1, grey: 0 },
  plannedKm: 50, doneKm: 29.2,
};
const key = `/api/coach/athlete/${RUNNER}/month`;

describe('runner-month-view', () => {
  it('the key carries a valid month only', () => {
    expect(monthKey('a b', null)).toBe('/api/coach/athlete/a%20b/month');
    expect(monthKey('x', '2026-12')).toBe('/api/coach/athlete/x/month?month=2026-12');
    expect(monthKey('x', '2026-13')).toBe('/api/coach/athlete/x/month');
  });
  it('a cell is its colour, a run with no session, or rest', () => {
    expect(cellTone({ kind: 'planned', color: 'orange' })).toBe('orange');
    expect(cellTone({ kind: 'planned', color: null })).toBe('grey');
    expect(cellTone({ kind: 'unplanned', color: null })).toBe('unplanned');
    expect(cellTone({ kind: 'rest', color: null })).toBe('rest');
  });
  it('km: one decimal, no trailing zero', () => {
    expect([km(10), km(10.04), km(15.25), km(null)]).toEqual(['10', '10', '15.3', '0']);
  });
  it('the month counts: non-zero colours in order; planned so far is their sum', () => {
    expect(summaryChips(month.summary)).toEqual([{ color: 'green', n: 1 }, { color: 'yellow', n: 1 }, { color: 'red', n: 1 }]);
    expect(plannedSoFar(month.summary)).toBe(3);
  });
  it('statuses', () => {
    expect([404, 403, 401, 500, undefined].map(monthErrorKey)).toEqual(['off', 'forbidden', 'staffOnly', 'failed', 'failed']);
  });
});

describe('the page', () => {
  it('flag off: fetches nothing and says the screen is not open', () => {
    h.flag = false;
    h.byKey['*'] = { data: month };
    const { container } = render(<RunnerMonthPage />);
    expect(h.keys.every((k) => k === null)).toBe(true);
    expect(container.textContent).toContain('המסך הזה עוד לא פתוח');
    expect(container.textContent).not.toContain('Avi Test');
  });

  it('flag still loading: neither fetched nor "off"', () => {
    h.flag = null;
    const { getByTestId, container } = render(<RunnerMonthPage />);
    expect(getByTestId('month-loading')).toBeTruthy();
    expect(h.keys.every((k) => k === null)).toBe(true);
    expect(container.textContent).not.toContain('לא פתוח');
  });

  it('a 404 (the route\'s flag off) reads as not open; a 403 shows no runner', () => {
    h.byKey[key] = { error: Object.assign(new Error('404'), { status: 404 }) };
    expect(render(<RunnerMonthPage />).container.textContent).toContain('המסך הזה עוד לא פתוח');
    cleanup();
    h.byKey[key] = { error: Object.assign(new Error('403'), { status: 403 }) };
    const { container } = render(<RunnerMonthPage />);
    expect(container.textContent).toContain('אין גישה ללוח החודשי הזה');
    expect(container.querySelector('[data-week]')).toBeNull();
  });

  it('Sunday-first weeks, the grid\'s colours, and each week\'s line', () => {
    h.byKey[key] = { data: month };
    const { container } = render(<RunnerMonthPage />);
    expect(container.querySelector('[dir="rtl"]')).toBeTruthy();
    const heads = [...container.querySelectorAll('[role="columnheader"]')].map((x) => x.textContent);
    expect(heads[0]).toBe('א׳');
    const rows = [...container.querySelectorAll('[data-week]')];
    expect(rows.map((r) => r.getAttribute('data-week'))).toEqual(['2026-11-29', '2026-12-06']);
    const first = [...rows[0].querySelectorAll('[data-date]')];
    expect(first[0].getAttribute('data-date')).toBe('2026-11-29');
    expect(first.map((c) => c.getAttribute('data-tone'))).toEqual(['rest', 'rest', 'green', 'rest', 'red', 'unplanned', 'rest']);
    expect(first[0].className).toContain('opacity');
    expect(first[2].getAttribute('aria-label')).toContain('לפי התוכנית');
    expect(first[2].getAttribute('aria-label')).toContain('Easy 10');
    expect(rows[0].querySelector('[data-week-line]')!.textContent).toBe('מתוכנן 22 ק״מ · בוצע 15.2 ק״מ · 1/2 אימונים');
    const today = rows[1].querySelector('[data-date="2026-12-06"]')!;
    expect(today.className).toContain('outline');
    expect(today.textContent).toContain('▼');
  });

  it('the month line and the colour counts; the arrows ask for the next month', () => {
    h.byKey['*'] = { data: month };
    const { container, getByLabelText } = render(<RunnerMonthPage />);
    expect(container.textContent).toContain('עד היום 29.2 ק״מ, מתוך 50 ק״מ בתוכנית של החודש');
    expect([...container.querySelectorAll('[data-count]')].map((x) => x.getAttribute('data-count'))).toEqual(['green', 'yellow', 'red']);
    fireEvent.click(getByLabelText('החודש הבא'));
    expect(h.keys).toContain(`${key}?month=2027-01`);
  });

  it('English renders the same board', () => {
    h.byKey[key] = { data: month };
    const { container } = render(<RunnerMonthPage />, 'en');
    expect(container.textContent).toContain('Planned 22 km · done 15.2 km · 1/2 sessions');
  });
});
