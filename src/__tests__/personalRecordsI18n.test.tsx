// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const api = vi.hoisted(() => ({ data: undefined as unknown }));
vi.mock('@/lib/api', () => ({
  useApi: (url: string | null) => ({ data: url ? api.data : undefined }),
}));

import { PersonalRecords } from '@/components/PersonalRecords';

const PRS = {
  distanceBests: [
    // Watch said 21.21 km in 1:24:20, scaled to the 21.097 km bucket. The label is the
    // fixed English one the API really sends (PR_BUCKETS).
    { key: 'hm', label: 'Half Marathon', meters: 21097, seconds: 5033, date: '2026-11-20T07:00:00Z', activityName: 'Tel Aviv', activityId: 'a1', sourceMeters: 21210 },
    { key: '5k', label: '5K', meters: 5000, seconds: 1100, date: '2026-10-01T06:00:00Z', activityName: null, activityId: 'a2', fromSegment: true },
  ],
  longestRun: { meters: 32150, km: 32.15, date: '2026-09-10T05:00:00Z', activityName: 'Long', activityId: 'a3' },
  bestMonth: { year: 2026, month: 9, km: 412.5 },
};

function show(locale: 'he' | 'en') {
  api.data = PRS;
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <PersonalRecords athleteId="x" />
    </NextIntlClientProvider>,
  );
  return document.body.textContent ?? '';
}

describe('PersonalRecords copy', () => {
  afterEach(() => cleanup());

  it('reads in Hebrew, distance names and badges included', () => {
    const text = show('he');
    expect(text).not.toMatch(/Half Marathon|HM|MAX/);
    for (const s of [
      'שיאים אישיים',
      'חצי מרתון',
      'מקס׳',
      'הקטע המהיר ביותר בתוך ריצה ארוכה יותר',
      'לפי המדידה בשעון: 21.21 ק״מ ב-1:24:20',
      'הריצה הארוכה ביותר',
      '32.15 ק״מ',
      'נפח',
      'החודש הכי נפחי',
      'אוקטובר 2026',
      '412.5 ק״מ',
      'מחושב אוטומטית מהריצות שלך (גרמין / סטרבה). זמן למרחק מדויק מחושב לפי המדידה של השעון, ולכן ייתכן הפרש קטן מזמן רשמי בתחרות.',
    ]) expect(text).toContain(s);
    // The two numbers keep their own LTR isolates inside the RTL sentence.
    expect(document.querySelectorAll('bdi[dir="ltr"]')).toHaveLength(2);
  });

  it('reads in English with no Hebrew left in the copy', () => {
    const text = show('en');
    for (const s of ['Personal records', 'Half marathon', 'HM', 'MAX','Fastest stretch within a longer run', 'As measured by the watch: 21.21 km in 1:24:20', 'Longest run', '32.15 km', 'Biggest month', 'October 2026', '412.5 km']) {
      expect(text).toContain(s);
    }
    expect(text).not.toMatch(/[֐-׿]/);
  });

  it('renders nothing with no records', () => {
    api.data = {};
    const { container } = render(
      <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">
        <PersonalRecords athleteId="x" />
      </NextIntlClientProvider>,
    );
    expect(container.innerHTML).toBe('');
  });
});
