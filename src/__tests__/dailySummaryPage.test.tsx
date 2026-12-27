// @vitest-environment happy-dom
/**
 * "סיכום יומי" (item 161) over GET /api/quality-summary: what is withheld is said and never shown as a number, a failed load is
 * not "nobody ran", an unmarked day leads to the last marked one, and with the switch off there is no page and no menu row. Synthetic data.
 */
import { act, cleanup, fireEvent, render as rtl, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { MANAGE_GROUPS, shownItems } from '@/lib/admin/manage-groups';
import { findPlaces } from '@/lib/search/places';
import { dayFrom, readHistory, weekStep, type HistoryAnswer, type SummaryAnswer } from '@/lib/quality-session/summary-view';

const h = vi.hoisted(() => ({ answer: {} as { data?: unknown; error?: unknown }, on: true as boolean | null, push: false, query: '', keys: [] as string[], mutate: vi.fn(), replace: vi.fn() }));
vi.mock('@/lib/api', () => ({ useApi: (k: string) => { h.keys.push(k); return { ...h.answer, mutate: h.mutate }; }, apiHeaders: async () => ({}) }));
vi.mock('@/lib/features/use-feature', () => ({ useFeatureState: () => h.on, useFeature: () => h.push }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<object>()), israelToday: () => '2026-12-23' }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('NOT_FOUND'); }, useRouter: () => ({ replace: h.replace }), useSearchParams: () => new URLSearchParams(h.query) }));
const { default: Page } = await import('@/app/(app)/dashboard/staff/daily-summary/page');

const vsPlan = { distance: { planned: 14, actual: 13.6 }, fastPace: { planned: 230, actual: 233 } };
const marked: SummaryAnswer = {
  updatedAt: '2026-12-23T07:40:00Z', minPeople: 4, date: '2026-12-22', weekMarked: ['2026-12-22', '2026-12-24'],
  day: {
    date: '2026-12-22', state: 'marked', workouts: ['אינטרוולים'], total: { planned: 48, ran: 36, noData: 7, missed: 5, answers: { answered: 22, effort: 7, pain: 3 } },
    groups: [
      { key: 'pack-1', name: 'דבוקה 1', kind: 'pack', workout: 'x', planned: 14, ran: 11, noData: 2, missed: 1, answers: { answered: 9, effort: 6.5, pain: 1 }, vsPlan },
      { key: 'level-1', name: 'רמה 1', kind: 'academy', workout: 'x', planned: 6, ran: 5, noData: 1, missed: 0, answers: { withheld: 'few_answers' }, vsPlan: { distance: { withheld: 'few_runs' }, fastPace: null } },
      { key: 'level-2', name: 'רמה 2', kind: 'academy', withheld: 'few_people' },
    ],
  },
};
const day = (date: string, state: 'not_marked' | 'upcoming') => ({ ...marked, date, day: { date, state } });
const old = (date: string) => ({ date, state: 'marked' as const, workouts: ['טמפו'], total: { planned: 47, ran: 33, noData: 9, missed: 5, answers: { withheld: 'few_answers' as const } } });
let pages: Record<string, HistoryAnswer | 'fail'>; let asked: string[];
beforeEach(() => {
  Object.assign(h, { answer: { data: marked }, on: true, push: false, query: 'date=2026-12-22', keys: [] }); h.mutate.mockClear(); h.replace.mockClear();
  asked = []; pages = { '2026-12-24': { days: [old('2026-12-22'), old('2026-12-19')], next: '2026-12-19' }, '2026-12-19': { days: [old('2026-12-17')], next: null } };
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url);
    const page = pages[new URLSearchParams(url.split('?')[1]).get('before')!];
    return page && page !== 'fail' ? new Response(JSON.stringify(page)) : new Response('{}', { status: 500 });
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const show = async (locale: 'he' | 'en' = 'he') => {
  const ui = rtl(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
  await act(async () => { for (let i = 0; i < 10; i += 1) await new Promise((ok) => setTimeout(ok, 0)); });
  return ui;
};

describe('a day with a marked workout', () => {
  it('the totals, the three groups of people, and plan against actual', async () => {
    const { container } = await show();
    const text = container.textContent!;
    for (const s of ['יום שלישי 22.12 · אינטרוולים', 'עודכן ב־09:40', '36/48', 'אין נתונים מהשעון 7', 'לא עשו את האימון 5', 'לפי 22 תשובות', 'בלי שמות', '20.12–26.12']) expect(text).toContain(s);
    const pack = container.querySelector('[data-group="pack-1"]')!.textContent!;
    for (const s of ['11/14', '6.5', 'ענו 9 מתוך 11', 'דיווח אחד', '14.0', '13.6', '3:50', '3:53']) expect(pack).toContain(s);
    expect(h.keys).toContain('/api/quality-summary?date=2026-12-22');
  });
  it('few answers, few runs and few people: the reason and no number; not in the plan is a dash, not 0', async () => {
    const { container } = await show();
    const one = container.querySelector('[data-group="level-1"]')!.textContent!;
    expect(one).toContain('ענו פחות מ־4');
    expect(one).toContain('פחות מ־4 ריצות');
    expect(one).toContain('קצב בחלק המהיר––');
    const two = container.querySelector('[data-group="level-2"]')!.textContent!;
    expect(two).toContain('יש כאן פחות מ־4 אנשים');
    expect(two.replace('רמה 2', '').replace('מ־4', '')).not.toMatch(/\d/);
  });
  it('before 08:00 the next morning: the answers are said to be on their way, the runs are there', async () => {
    const total = { planned: 48, ran: 36, noData: 7, missed: 5, answers: { withheld: 'not_yet' } };
    h.answer = { data: { ...marked, day: { ...marked.day, total, groups: [] } } };
    const text = (await show()).container.querySelector('[data-testid="total"]')!.textContent!;
    expect(text).toContain('36/48');
    expect(text).toContain('התשובות יוצגו בבוקר שאחרי, מ־08:00');
    expect(text).not.toContain('ענו פחות');
  });
  it('distance and pace that are not out yet are not "fewer than 4 runs"', async () => {
    const notYet = { withheld: 'not_yet' };
    h.answer = { data: { ...marked, day: { ...marked.day, groups: [{ ...(marked.day as unknown as { groups: object[] }).groups[0], answers: notYet, vsPlan: { distance: notYet, fastPace: notYet } }] } } };
    const pack = (await show()).container.querySelector('[data-group="pack-1"]')!.textContent!;
    expect(pack).toContain('11/14');
    expect(pack).toContain('המרחק והקצב יוצגו בבוקר שאחרי, מ־08:00');
    expect(pack).toContain('קצב בחלק המהירעוד לאעוד לא');
    expect(pack).not.toContain('פחות מ־4');
  });
  it('every group withheld: no total is made up', async () => {
    h.answer = { data: { ...marked, day: { ...marked.day, total: null, groups: [{ key: 'level-2', name: 'רמה 2', kind: 'academy', withheld: 'few_people' }] } } };
    const { container } = await show();
    expect(container.querySelector('[data-testid="total"]')).toBeNull();
    expect(container.textContent).toContain('אין סיכום כללי');
  });
  it('English', async () => {
    const text = (await show('en')).container.textContent!;
    for (const s of ['Daily summary', 'Tuesday 22.12', 'From 22 answers', '9 of 11 answered', 'One report', 'Fewer than 4 answered', 'Earlier days']) expect(text).toContain(s);
  });
});

describe('the other states', () => {
  it('not marked: says so, and leads to the marked day before it', async () => {
    h.query = 'date=2026-12-19'; h.answer = { data: day('2026-12-19', 'not_marked') };
    const ui = await show();
    expect(ui.container.textContent).toContain('לא סומן אימון חשוב ביום הזה');
    fireEvent.click(ui.getByText(/ליום המסומן הקודם/));
    expect(h.replace).toHaveBeenCalledWith('/dashboard/staff/daily-summary?date=2026-12-17', { scroll: false });
  });
  it('no runs yet: the 08:00 message is promised only while it is on', async () => {
    h.answer = { data: { ...marked, day: { ...marked.day, state: 'no_runs_yet' } } };
    const off = (await show()).container.textContent!;
    expect(off).toContain('עוד אין ריצות של האימון הזה');
    expect(off).not.toContain('08:00');
    expect(off).not.toContain('36/48');
    cleanup(); h.push = true;
    expect((await show()).container.textContent).toContain('ההודעה לצוות תצא מחר ב־08:00');
  });
  it('a marked day still to come', async () => {
    h.query = 'date=2026-12-24'; h.answer = { data: day('2026-12-24', 'upcoming') };
    expect((await show()).container.textContent).toContain('האימון הזה עוד לא היה');
  });
  it('failed: not "nobody ran", with a retry, and the earlier days stay', async () => {
    h.answer = { error: Object.assign(new Error('500'), { status: 500 }) };
    const ui = await show();
    expect(ui.container.textContent).toContain('זה לא אומר שלא רצו');
    expect(ui.container.textContent).toContain('33/47');
    fireEvent.click(ui.getByText('לנסות שוב'));
    expect(h.mutate).toHaveBeenCalled();
  });
  it('the answer of another day is not shown under this one', async () => {
    h.query = 'date=2026-12-21';
    const { container } = await show();
    expect(container.textContent).not.toContain('36/48');
    expect(container.querySelector('[data-testid="day-loading"]')).toBeTruthy();
  });
  it('refused: the staff notice only', async () => {
    h.answer = { error: Object.assign(new Error('403'), { status: 403 }) };
    const text = (await show()).container.textContent!;
    expect(text).toContain('לצוות המועדון בלבד');
    expect(text).not.toContain('לנסות שוב');
  });
});

describe('the earlier days', () => {
  it('five at a time, more on request, and a failed page is asked for again', async () => {
    pages['2026-12-19'] = 'fail';
    const ui = await show();
    expect(asked[0]).toBe('/api/quality-summary?before=2026-12-24&limit=5');
    fireEvent.click(ui.getByText('עוד ימים'));
    await waitFor(() => expect(ui.container.textContent).toContain('לא הצלחנו לטעון את הימים הקודמים'));
    expect(ui.container.textContent).toContain('19.12');
    pages['2026-12-19'] = { days: [old('2026-12-17')], next: null };
    fireEvent.click(ui.getByText('לנסות שוב'));
    await waitFor(() => expect(ui.container.textContent).toContain('17.12'));
    expect(ui.queryByText('עוד ימים')).toBeNull();
  });
  it('an empty page that goes on is followed', async () => {
    const read = vi.fn(async (p: string) => (p.includes('before=c') ? { days: [old('a')], next: null } : { days: [], next: p.includes('before=a') ? 'b' : 'c' }));
    expect((await readHistory(read, 'a', 5)).days).toHaveLength(1);
    expect(read).toHaveBeenCalledTimes(3);
  });
});

describe('days and the menu', () => {
  it('a day outside the route\'s limits, or no day at all, is today', () => {
    expect(['2026-12-22', '2026-12-30', '2026-12-31', '2026-02-31', 'x', null].map((d) => dayFrom(d, '2026-12-23'))).toEqual(['2026-12-22', '2026-12-30', ...Array(4).fill('2026-12-23')]);
    expect([weekStep('2026-12-22', -1, '2026-12-23'), weekStep('2026-12-26', 1, '2026-12-23'), weekStep('2026-12-30', 1, '2026-12-23')]).toEqual(['2026-12-15', '2026-12-30', null]);
  });
  it('off: no page, no menu row, not in the search; nothing is drawn before it is known', async () => {
    h.on = null; expect((await show()).container.textContent).toBe(''); cleanup();
    h.on = false; vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(show()).rejects.toThrow('NOT_FOUND');
    const staff = MANAGE_GROUPS.find((g) => g.key === 'staff')!, on = { quality_summary_page: true };
    const hrefs = (f: Record<string, boolean>, club?: boolean) => shownItems(staff, f, club).map((i) => i.href);
    expect(hrefs({})).not.toContain('/dashboard/staff/daily-summary');
    expect(hrefs(on)[1]).toBe('/dashboard/staff/daily-summary');
    expect(hrefs(on, false)).not.toContain('/dashboard/staff/daily-summary');
    const found = (features?: Record<string, boolean>) => findPlaces({ role: 'admin', features }, 'סיכום יומי').map((p) => p.href);
    expect(found()).not.toContain('/dashboard/staff/daily-summary');
    expect(found(on)).toContain('/dashboard/staff/daily-summary');
  });
});
