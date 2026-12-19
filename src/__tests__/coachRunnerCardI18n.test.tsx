import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const person = {
  id: 'a1', name: 'Test Runner', role: 'runner', groupName: null, status: 'active', approved: true,
  source: 'garmin', lastRunDay: '2026-12-14', lastSeenAt: '2026-12-01T08:00:00Z', isAcademy: true,
};
const item = { athleteId: 'a1', name: 'Test Runner', createdAt: '2026-12-16T08:00:00Z', messages: [] };

vi.mock('@/components/coach-space/shared', async (orig) => ({
  ...(await orig<typeof import('@/components/coach-space/shared')>()),
  usePeople: () => ({ data: { people: [person], today: '2026-12-17' } }),
  useVolume: () => ({ data: {
    weeks: ['2026-12-07', '2026-12-14'],
    athletes: [{ athleteId: 'a1', series: [10, 20.5], thisWeekKm: 20.5, thisWeekRuns: 1, avgKm: 15, peakKm: 21 }],
  } }),
  useFeedback: () => ({ data: { items: [
    { ...item, id: 'f1', pain: true, painDetail: 'knee', comment: 'ok run' },
    { ...item, id: 'f2', pain: false, difficulty: 7 },
  ] } }),
}));

import { RunnerCard } from '@/components/coach-space/RunnerCard';

const html = (locale: 'he' | 'en', id = 'a1') => renderToStaticMarkup(
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
    <RunnerCard athleteId={id} />
  </NextIntlClientProvider>,
);
const text = (locale: 'he' | 'en', id?: string) => html(locale, id).replace(/<[^>]+>/g, '');

describe('coach-space RunnerCard copy', () => {
  it('keeps the Hebrew copy as it was', () => {
    const out = text('he');
    for (const s of ['אקדמיה', 'Garmin מחובר', 'לא נפתחה מאז 1.12', 'לפני 3 ימים', '20.5 ק״מ · 1 ריצה',
      '2 שבועות אחורה · ממוצע 15 ק״מ · שיא 21', 'כאב · knee', '״ok run״', 'קושי 7', 'הפרופיל המלא']) expect(out).toContain(s);
  });

  it('renders English with no Hebrew left', () => {
    const out = text('en');
    for (const s of ['Academy', 'Garmin connected', 'Not opened since 1.12', '3 days ago', '20.5 km · 1 run',
      'Last 2 weeks · average 15 km · peak 21', 'Pain · knee', '“ok run”', 'Difficulty 7', 'Full profile']) expect(out).toContain(s);
    expect(out).not.toContain('1 runs');
    expect(out).not.toMatch(/[\u0590-\u05FF]/);
  });

  it('keeps numbers left-to-right and follows the page direction', () => {
    expect(html('he')).toContain('<bdi dir="ltr">20.5</bdi>');
    expect(html('en')).not.toContain('dir="rtl"');
  });

  it('translates the loading line', () => {
    expect(text('he', 'x')).toBe('טוען…');
    expect(text('en', 'x')).toBe('Loading…');
  });
});
