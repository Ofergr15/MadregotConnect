import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const api = vi.hoisted(() => ({ value: {} as { data?: unknown } }));
vi.mock('@/lib/api', () => ({ useApi: () => api.value }));

import { PersonalRecords } from '@/components/PersonalRecords';

const best = (over: object) => ({
  key: '5k', label: '5K', meters: 5000, seconds: 1200, date: null, activityName: null, ...over,
});

function html(locale: 'he' | 'en') {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <PersonalRecords athleteId="a1" />
    </NextIntlClientProvider>,
  );
}
/** The visible text, one `|` per element boundary. */
const text = (out: string) => out.replace(/<bdi dir="ltr">(.*?)<\/bdi>/g, '[$1]').replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');

describe('PersonalRecords copy', () => {
  beforeEach(() => {
    api.value = {
      data: {
        distanceBests: [
          best({ fromSegment: true }),
          best({ key: 'hm', label: '21.1K', meters: 21097, seconds: 5033, sourceMeters: 21210, date: '2026-12-06T22:30:00Z' }),
        ],
        longestRun: { meters: 32500, km: 32.5, date: null, activityName: null },
        bestMonth: { year: 2026, month: 9, km: 1234.5 },
      },
    };
  });

  it('reads in Hebrew exactly as it did before the strings moved', () => {
    const date = new Date('2026-12-06T22:30:00Z').toLocaleDateString('he-IL', { day: 'numeric', month: 'short', year: '2-digit', timeZone: 'UTC' });
    expect(text(html('he'))).toBe(
      '|שיאים אישיים' +
      '|5K|5K|הקטע המהיר ביותר בתוך ריצה ארוכה יותר|20:00' +
      `|HM|21.1K|${date}|לפי המדידה בשעון: [21.21] ק״מ ב-[1:24:20]|1:23:53` +
      '|MAX|הריצה הארוכה ביותר|32.5 ק״מ' +
      '|נפח|החודש הכי נפחי|אוקטובר 2026|1234.5 ק״מ' +
      '|מחושב אוטומטית מהריצות שלך (גרמין / סטרבה). זמן למרחק מדויק מחושב לפי המדידה של השעון, ולכן ייתכן הפרש קטן מזמן רשמי בתחרות.|',
    );
  });

  it('reads in English with no Hebrew left', () => {
    const out = text(html('en'));
    expect(out).not.toMatch(/[א-ת]/);
    expect(out).toContain('|Measured by the watch: [21.21] km in [1:24:20]|');
    expect(out).toContain('|October 2026|1234.5 km|');
    expect(out).toContain('|6 Dec 26|');
  });

  it('names every month in order', () => {
    const names = (locale: 'he' | 'en') => Array.from({ length: 12 }, (_, month) => {
      api.value = { data: { bestMonth: { year: 2026, month, km: 1 } } };
      return text(html(locale)).match(/\|([^|]+) 2026\|/)?.[1];
    });
    expect(names('he')).toEqual(['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר']);
    expect(names('en')).toEqual(['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']);
  });
});
