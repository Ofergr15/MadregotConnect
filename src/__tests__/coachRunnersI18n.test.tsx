import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const person = { id: 'a1', name: 'Test Runner', role: 'runner', groupName: 'A', status: 'active', approved: true, source: null, lastRunDay: null };

vi.mock('@/components/coach-space/shared', async (orig) => ({
  ...(await orig<typeof import('@/components/coach-space/shared')>()),
  usePeople: () => ({ data: { people: [person], today: '2026-12-17' } }),
  useVolume: () => ({ data: { athletes: [{ athleteId: 'a1', squad: 'A', series: [10, 20], thisWeekKm: 20, thisWeekRuns: 0 }] } }),
  useFeedback: () => ({ data: { items: [] } }),
  useOpenRunner: () => () => {},
  painIds: () => new Set<string>(),
}));

import { CoachRunners } from '@/components/coach-space/Runners';

const html = (locale: 'he' | 'en') => renderToStaticMarkup(
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
    <CoachRunners />
  </NextIntlClientProvider>,
);

describe('CoachRunners copy', () => {
  it('has the same keys in both locales', () => {
    expect(Object.keys(en.coachSpaceRunners).sort()).toEqual(Object.keys(he.coachSpaceRunners).sort());
  });

  it('renders Hebrew filters, flags and legend', () => {
    const out = html('he');
    for (const s of ['רצים', 'כולם', 'לא רצו', 'בלי שעון', 'חיפוש רץ', '· בלי שעון', '· אין ריצה השבוע', 'שבוע שעבר']) expect(out).toContain(s);
  });

  it('renders English and keeps pack letters', () => {
    const out = html('en');
    for (const s of ['Runners', 'All', 'No watch', 'Search runners', '· No watch', '· Hasn&#x27;t run this week', 'Last week', 'This week']) expect(out).toContain(s);
    for (const v of [he.coachSpaceRunners.all, he.coachSpaceRunners.noWatch, he.coachSpaceRunners.hint]) expect(out).not.toContain(v);
  });
});
