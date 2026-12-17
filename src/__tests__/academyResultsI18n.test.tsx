import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const api = vi.hoisted(() => ({ data: {} as unknown }));
vi.mock('@/lib/api', () => ({ useApi: () => ({ data: api.data }), apiHeaders: async () => ({}) }));

import { PersonalRecords } from '@/components/PersonalRecords';

const HE_MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];

const html = (locale: 'he' | 'en') =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <PersonalRecords athleteId="a1" />
    </NextIntlClientProvider>,
  );

afterEach(() => { api.data = {}; });

describe.each(['academyResults', 'personalRecords'] as const)('%s messages', (ns) => {
  it('has the same keys in both locales, alphabetical', () => {
    const keys = Object.keys(he[ns]);
    expect(Object.keys(en[ns])).toEqual(keys);
    expect(keys).toEqual([...keys].sort());
  });
});

describe('PersonalRecords copy', () => {
  const full = {
    distanceBests: [
      { key: 'hm', label: 'Half', meters: 21097, seconds: 5033, date: '2026-03-01T22:30:00Z', activityName: null, sourceMeters: 21210 },
      { key: '5k', label: '5K', meters: 5000, seconds: 1200, date: null, activityName: null, fromSegment: true },
    ],
    longestRun: { meters: 32100, km: 32.1, date: null, activityName: null },
    bestMonth: { year: 2026, month: 2, km: 410 },
  };

  it('Hebrew reads exactly as it did before the move', () => {
    api.data = full;
    const out = html('he');
    expect(out).toContain('לפי המדידה בשעון: <bdi dir="ltr">21.21</bdi> ק״מ ב-<bdi dir="ltr">1:24:20');
    expect(out).toContain('הקטע המהיר ביותר בתוך ריצה ארוכה יותר');
    expect(out).toContain('32.1 ק״מ');
    expect(out).toContain('מרץ 2026');
  });

  it('Hebrew month names are unchanged', () => {
    HE_MONTHS.forEach((name, month) => {
      api.data = { bestMonth: { year: 2026, month, km: 1 } };
      expect(html('he')).toContain(`>${name} 2026<`);
    });
  });

  it('English has no Hebrew left', () => {
    api.data = full;
    const out = html('en');
    expect(out).toContain('Personal records');
    expect(out).toContain('March 2026');
    expect(out).not.toMatch(/[\u0590-\u05FF]/);
  });
});
