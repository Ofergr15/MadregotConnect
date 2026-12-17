import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { CORE_RUNNER_LABEL } from '@/lib/core-runner';

const api = vi.hoisted(() => ({ data: {} as unknown }));
vi.mock('@/lib/api', () => ({ useApi: () => ({ data: api.data }) }));

import CoreRunnerBadge from '@/components/CoreRunnerBadge';
import { PersonalRecords } from '@/components/PersonalRecords';

const HEBREW = /[֐-׿]/;
const HE_MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];

const html = (locale: 'he' | 'en', node: React.ReactNode) => renderToStaticMarkup(
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>,
);

const best = { key: 'hm', label: 'Half', meters: 21097, seconds: 5033, date: '2026-03-05T22:30:00Z', activityName: 'Race', activityId: 'a1' };
const data = (month = 2) => ({
  distanceBests: [{ ...best, sourceMeters: 21210 }, { ...best, key: '5k', label: '5K', fromSegment: true }],
  longestRun: { meters: 42200, km: 42.2, date: null, activityName: null },
  bestMonth: { year: 2026, month, km: 1234.5 },
});

describe('PersonalRecords', () => {
  it('keeps the Hebrew copy as it was', () => {
    api.data = data();
    const out = html('he', <PersonalRecords athleteId="x" />);
    for (const s of ['שיאים אישיים', 'הריצה הארוכה ביותר', '42.2 ק״מ', 'נפח', 'החודש הכי נפחי', '1234.5 ק״מ',
      'הקטע המהיר ביותר בתוך ריצה ארוכה יותר', 'לפי המדידה בשעון: <bdi dir="ltr">21.21</bdi> ק״מ ב-<bdi dir="ltr">1:24:20</bdi>',
      'ולכן ייתכן הפרש קטן מזמן רשמי בתחרות.']) expect(out).toContain(s);
  });

  it('names every month as the old hardcoded list did', () => {
    HE_MONTHS.forEach((name, month) => {
      api.data = data(month);
      expect(html('he', <PersonalRecords athleteId="x" />)).toContain(`>${name} 2026<`);
    });
  });

  it('has no Hebrew in the en locale', () => {
    api.data = data();
    const out = html('en', <PersonalRecords athleteId="x" />);
    expect(out).toContain('Personal records');
    expect(out).toContain('March 2026');
    expect(out).not.toMatch(HEBREW);
  });
});

describe('CoreRunnerBadge', () => {
  it.each(['mark', 'chip'] as const)('%s is labelled in both locales', (variant) => {
    expect(html('he', <CoreRunnerBadge variant={variant} />)).toContain(CORE_RUNNER_LABEL);
    const out = html('en', <CoreRunnerBadge variant={variant} />);
    expect(out).toContain('Core runner');
    expect(out).not.toMatch(HEBREW);
  });
});
