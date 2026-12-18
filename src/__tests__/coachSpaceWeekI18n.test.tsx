// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

// Synthetic data only. 2026-12-15 is a Tuesday; the plan week starts Sunday 2026-12-13.
vi.mock('@/components/coach-space/shared', async (orig) => ({
  ...(await orig<typeof import('@/components/coach-space/shared')>()),
  usePeople: () => ({ data: { today: '2026-12-15', people: [{ id: 'p1', name: 'Quiet Runner', source: null }] } }),
  useVolume: () => ({ data: { weeks: [], athletes: [] } }),
  useOpenRunner: () => () => {},
  useWeek: () => ({
    weekStart: '2026-12-13',
    week: { data: {
      weekStart: '2026-12-13',
      plan: { status: 'draft' },
      days: [
        { date: '2026-12-13', dayOfWeek: 0, sessions: [], team: false },
        { date: '2026-12-14', dayOfWeek: 1, sessions: [{ name: 'Easy', km: 8 }], team: true },
      ],
    } },
    watch: { data: { planDays: [1], runners: [] } },
  }),
}));
vi.mock('@/lib/coach-space/model', async (orig) => ({
  ...(await orig<typeof import('@/lib/coach-space/model')>()),
  kmByPack: () => [],
  notRunThisWeek: (people: Array<{ id: string }>) => [{ person: { id: people[0].id, name: 'Quiet Runner', source: null }, lastWeekKm: 0 }],
}));

const { CoachWeek } = await import('@/components/coach-space/Week');

async function show(locale: 'he' | 'en') {
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <CoachWeek />
      </NextIntlClientProvider>,
    );
  });
  return document.body.textContent!;
}

describe('coach space Week copy', () => {
  afterEach(cleanup);

  it('renders the Hebrew it rendered before the strings moved', async () => {
    const text = await show('he');
    for (const s of [
      'עוד לא פורסמה לרצים', 'לפרסם', 'קבוצתי', 'ק״מ השבוע לפי דבוקה', 'עד עכשיו',
      'עוד אין ריצות השבוע', 'עוד לא רצו השבוע', 'גם לא בשבוע שעבר', 'בלי שעון', 'לכרטיס',
    ]) expect(text).toContain(s);
  });

  it('renders English with no Hebrew left over', async () => {
    const text = await show('en');
    for (const s of ['This week', 'Publish', 'Group session', 'Km this week by pack', 'No runs this week yet', 'No watch', 'Open card']) {
      expect(text).toContain(s);
    }
    expect(text).not.toMatch(/[\u0590-\u05FF]{3,}/);
  });
});
