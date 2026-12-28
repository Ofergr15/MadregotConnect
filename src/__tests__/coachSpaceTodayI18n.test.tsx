// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

// Tuesday 2026-12-15; tomorrow (Wednesday) is in the same plan week.
const state = {
  people: { today: '2026-12-15', people: [] as unknown[] } as { today: string; people: unknown[] } | undefined,
  items: [
    { id: 'f1', athleteId: 'p2', name: 'Dana Levi', createdAt: '2026-12-14T08:00:00Z', difficulty: 7, pain: true, comment: 'hello', wantsFeedback: true },
    { id: 'f2', athleteId: 'p3', name: 'Noa', createdAt: '2026-12-15T08:00:00Z', wantsFeedback: true },
  ],
  going: 4,
  bare: undefined as unknown[] | undefined,
};

vi.mock('@/lib/api', () => ({ useApi: () => ({ data: { goingCount: state.going, total: 5, roster: [] } }) }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/coach-space/model', async (orig) => ({
  ...(await orig<typeof import('@/lib/coach-space/model')>()),
  todaySplit: () => ({ ran: [{ id: 'p1', name: 'Ran One' }], notYet: [{ id: 'p2', name: 'Dana Levi' }], notConnected: state.bare }),
  waitingFeedback: (items: unknown[]) => items,
  askCount: () => 3,
}));
vi.mock('@/components/coach-space/shared', async (orig) => ({
  ...(await orig<typeof import('@/components/coach-space/shared')>()),
  usePeople: () => ({ data: state.people }),
  useFeedback: () => ({ data: { items: state.items }, mutate: () => {} }),
  useOpenRunner: () => () => {},
  useWeek: () => ({
    week: { data: {
      weekStart: '2026-12-13',
      plan: { status: 'pushed' },
      teamDays: [],
      days: [
        { date: '2026-12-15', sessions: [{ name: '', km: 12 }] },
        { date: '2026-12-16', sessions: [{ name: '', km: 8 }], team: true },
      ],
    } },
    watch: { data: { planDays: [2, 3], runners: [{ athleteId: 'p1', days: ['none', 'none', 'ok', 'ok', 'none', 'none', 'none'] }] } },
  }),
}));

const { CoachToday } = await import('@/components/coach-space/Today');

async function show(locale: 'he' | 'en') {
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <CoachToday />
      </NextIntlClientProvider>,
    );
  });
  return document.body;
}

describe('coach space Today copy', () => {
  afterEach(() => { cleanup(); state.going = 4; state.bare = undefined; state.people = { today: '2026-12-15', people: [] }; });

  it('renders the same Hebrew as before the strings moved', async () => {
    const body = await show('he');
    const text = body.textContent!;
    for (const s of [
      'היום', '1/2', 'רצו היום', 'פורסם · נשלח ל־1 שעונים', 'ק״מ', '1 רצו עם האימון מהשעון',
      'עוד לא רצו · 1', 'לשלוח תזכורת עדינה', 'עוד לא מחובר — אין עדיין שליחה של תזכורת ריצה',
      'משוב שמחכה לתשובה', ' · קושי 7', ' · כאב', ' · ביקש משוב 3 פעמים', '״hello״',
      'ועוד 1 משובים שמחכים', 'מחר · רביעי · קבוצתי', 'פורסם · נשלח ל־1 שעונים', '4 אישרו הגעה', 'שליחה',
    ]) expect(text).toContain(s);
    const ta = body.querySelector('textarea')!;
    expect(ta.getAttribute('placeholder')).toBe('לכתוב תשובה…');
    expect(ta.getAttribute('aria-label')).toBe('תשובה');
    // numbers stay in their LTR isolate
    expect([...body.querySelectorAll('bdi')].some((b) => b.textContent === '4')).toBe(true);
  });

  it('renders English from the English catalogue', async () => {
    const body = await show('en');
    const text = body.textContent!;
    for (const s of ['Today', 'ran today', 'Published · sent to 1 watches', 'Tomorrow · Wednesday · team', '4 confirmed they are coming', '12 km']) {
      expect(text).toContain(s);
    }
    // Only the quick-reply chips (QUICK_REPLIES in lib/coach-space/model) stay Hebrew.
    expect(text).not.toMatch(/רצו|מחר ·|פורסם|רביעי/);
  });

  it('nothing connected: a card of their own, and the total is still everybody', async () => {
    expect((await show('he')).textContent).not.toContain('בלי שעון מחובר');
    cleanup();
    state.bare = [{ id: 'p9', name: 'Bare One' }];
    const text = (await show('he')).textContent!;
    for (const s of ['1/3', 'עוד לא רצו · 1', 'בלי שעון מחובר · 1', 'לא ידוע אם רצו', 'Bare One']) expect(text).toContain(s);
  });

  it('nobody confirmed', async () => {
    state.going = 0;
    const body = await show('he');
    expect(body.textContent).toContain('אף אחד לא אישר הגעה');
  });

  it('loading state keeps the title', async () => {
    state.people = undefined;
    const body = await show('he');
    expect(body.textContent).toContain('היום');
  });
});
