// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

// Synthetic runner only.
const PEOPLE = {
  today: '2026-12-18',
  people: [{
    id: 'r1', name: 'Test Runner', groupName: null, isAcademy: true, source: 'garmin',
    lastRunDay: '2026-12-15', lastSeenAt: '2026-12-01T08:00:00Z', avatarUrl: null,
  }],
};
const VOLUME = {
  weeks: ['2026-12-01', '2026-12-08', '2026-12-15'],
  athletes: [{ athleteId: 'r1', series: [40, 50, 12], thisWeekKm: 12, thisWeekRuns: 1, avgKm: 34, peakKm: 50 }],
};
const FEEDBACK = {
  items: [
    { id: 'f1', athleteId: 'r1', createdAt: '2026-12-16T10:00:00Z', pain: true, painDetail: null, comment: null, difficulty: 7, messages: [] },
    { id: 'f2', athleteId: 'r1', createdAt: '2026-12-14T10:00:00Z', pain: false, painDetail: null, comment: 'ok', difficulty: null, messages: [] },
  ],
};

vi.mock('@/lib/api', () => ({
  useApi: (key: string) => ({
    data: key.startsWith('/api/admin/people') ? PEOPLE : key.startsWith('/api/coach/volume') ? VOLUME : FEEDBACK,
  }),
}));
vi.mock('@/components/club-numbers/charts', () => ({ Columns: () => null }));

import { RunnerCard } from '@/components/coach-space/RunnerCard';

/** The runner card reads its copy from messages/{he,en}.json under `coachSpaceRunnerCard`. */

type Ns = Record<string, string>;
const HE = (he as unknown as Record<string, Ns>).coachSpaceRunnerCard;
const EN = (en as unknown as Record<string, Ns>).coachSpaceRunnerCard;

async function mount(locale: 'he' | 'en') {
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <RunnerCard athleteId="r1" />
      </NextIntlClientProvider>,
    );
  });
}
const text = () => document.body.textContent ?? '';

afterEach(() => { cleanup(); });

describe('coachSpaceRunnerCard copy', () => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(EN).sort()).toEqual(Object.keys(HE).sort());
  });

  it('renders the Hebrew as before', async () => {
    await mount('he');
    const s = text();
    for (const w of ['אקדמיה', 'שעון', 'Garmin מחובר', 'לא נפתחה מאז 1.12', 'ריצה אחרונה', 'לפני 3 ימים',
      'השבוע', '12 ק״מ · 1 ריצות', '3 שבועות אחורה · ממוצע 34 ק״מ · שיא 50', 'משובים אחרונים', 'כאב', 'קושי 7', '״ok״', 'הפרופיל המלא']) {
      expect(s).toContain(w);
    }
    expect(document.querySelectorAll('bdi[dir="ltr"]').length).toBeGreaterThan(4);
  });

  it('renders the card in English', async () => {
    await mount('en');
    const s = text();
    for (const w of ['Academy', 'Watch', 'Garmin connected', 'Not opened since 1.12', 'Last run', '3 days ago',
      'This week', '12 km · 1 run', '3 weeks back · average 34 km · peak 50', 'Recent feedback', 'Pain', 'Difficulty 7', '“ok”']) {
      expect(s).toContain(w);
    }
    for (const w of ['שעון', 'השבוע', 'משובים', 'ק״מ']) expect(s).not.toContain(w);
  });
});
