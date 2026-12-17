// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { ImprovementChart } from '@/components/academy/ImprovementChart';
import type { TrendPoint, TrendSeries } from '@/lib/academy/tests';

const point = (testId: string, date: string, paceSec: number, deltaPrevSec: number | null): TrendPoint => ({
  testId, date, protocol: '30min', distanceM: 6420, durationSec: 1800, paceSec, avgHr: null,
  deltaPrevSec, deltaFirstSec: null,
  directionPrev: deltaPrevSec === null ? null : deltaPrevSec < 0 ? 'improved' : 'regressed',
  directionFirst: null,
});

const trend = (over: Partial<TrendSeries> = {}): TrendSeries => ({
  protocol: '30min',
  points: [point('t1', '2026-02-18', 300, null), point('t2', '2026-09-14', 273, -27)],
  totalDeltaSec: -27,
  totalDirection: 'improved',
  spanDays: 210,
  excluded: [{ testId: 't3', date: '2026-05-02', reason: 'rain' }, { testId: 't4', date: '2026-06-02', reason: 'gps' }],
  ...over,
});

function show(locale: 'he' | 'en', series: TrendSeries, heading?: string) {
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <ImprovementChart trend={series} heading={heading} />
    </NextIntlClientProvider>,
  );
}
const text = () => (document.body.textContent ?? '').replace(/\s+/g, ' ');

describe('ImprovementChart copy', () => {
  afterEach(() => cleanup());

  it('reads in Hebrew exactly as before the strings moved', () => {
    show('he', trend());
    for (const s of [
      'השיפור שלך', 'שנ׳/ק״מ', 'קצב סף לפי טסט 30 דקות · גבוה בגרף = מהיר יותר',
      'תאריך', 'מרחק (ק״מ)', 'קצב', 'שינוי', 'בסיס', 'פבר׳ 26', 'ספט׳ 26',
      '2 טסטים לא נכנסו לגרף', '27 שניות לקילומטר מהר יותר על פני 7 חודשים, לפי 2 טסטים.',
    ]) expect(text()).toContain(s);
  });

  it('says one excluded test and a slower span in Hebrew', () => {
    show('he', trend({ totalDeltaSec: 12, totalDirection: 'regressed', excluded: [{ testId: 't3', date: '2026-05-02', reason: 'rain' }] }));
    expect(text()).toContain('טסט אחד לא נכנס לגרף');
    expect(text()).toContain('12 שניות לקילומטר לאט יותר על פני 7 חודשים, לפי 2 טסטים.');
  });

  it('keeps a heading the caller passes', () => {
    show('he', trend(), 'השיפור של דור');
    expect(text()).toContain('השיפור של דור');
    expect(text()).not.toContain('השיפור שלך');
  });

  it('reads in English', () => {
    show('en', trend());
    for (const s of [
      'Your improvement', 's/km', 'Threshold pace by 30-minute test · higher on the chart = faster',
      'Date', 'Distance (km)', 'Baseline', 'Feb 26', 'Sep 26', '2 tests were left out of the chart',
      '27 seconds per km faster over 7 months, from 2 tests.',
    ]) expect(text()).toContain(s);
  });

  it('shows the empty state with no tests', () => {
    show('he', trend({ points: [], totalDeltaSec: null, totalDirection: null, spanDays: null, excluded: [] }));
    expect(text()).toContain('עוד לא נרשם טסט. הטסט הראשון הוא קו הבסיס.');
  });
});
