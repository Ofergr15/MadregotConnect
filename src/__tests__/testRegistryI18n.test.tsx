// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { RegistryList } from '@/components/academy/TestRegistry';
import type { Registry, RegistryRow } from '@/lib/academy/tests';

const row = (name: string, over: Partial<RegistryRow> = {}): RegistryRow => ({
  athleteId: name, name, bandNumber: 1, lastTestDate: '2026-12-01', lastTestId: `t-${name}`, lastPaceSec: 240,
  deltaSec: -3, direction: 'improved', ageDays: 16, excludedCount: 0, overdue: false, ...over,
});
const untested = { lastTestDate: null, lastTestId: null, lastPaceSec: null, deltaSec: null, direction: null, ageDays: null, overdue: true };

const full: Registry = {
  rows: [
    row('Noa Barak', { overdue: true, ageDays: 150, lastTestDate: '2026-07-20', deltaSec: 4, direction: 'regressed' }),
    row('Yoav Cohen', untested),
    row('Raz Kedem', { ...untested, excludedCount: 1 }),
    row('Tamar Gold', { ...untested, excludedCount: 2 }),
    row('Dana Levi'),
    row('Omer Paz', { deltaSec: null, direction: null }),
    row('Gil Adar', { deltaSec: 0, direction: 'same' }),
  ],
  summary: { improved: 1, same: 1, regressed: 1, noDelta: 4, overdue: 4, neverTested: 3 },
  byBand: [
    { bandNumber: 1, athletes: 5, averageDeltaSec: -2.6, direction: 'improved' },
    { bandNumber: 2, athletes: 1, averageDeltaSec: null, direction: null },
    { bandNumber: null, athletes: 1, averageDeltaSec: 0, direction: 'same' },
  ],
};
const of = (rows: RegistryRow[]): Registry => ({ ...full, rows, byBand: [] });

const CASES: Record<string, Registry> = {
  full,
  oneStale: of([row('Yoav Cohen', untested)]),
  allCurrent: of([row('Dana Levi'), row('Omer Paz')]),
  empty: of([]),
};

/** Rendered with the per-trainee rows open. */
function html(locale: 'he' | 'en', registry: Registry) {
  const { container } = render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <RegistryList registry={registry} onStartRound={() => {}} onAnalyse={() => {}} />
    </NextIntlClientProvider>,
  );
  const toggle = container.querySelector('button[aria-expanded]');
  if (toggle) fireEvent.click(toggle);
  const out = container.innerHTML;
  cleanup();
  return out;
}

describe('TestRegistry copy', () => {
  afterEach(cleanup);

  it('reads in Hebrew exactly as it did before the strings moved', () => {
    const out = html('he', full);
    expect(out).toContain('<bdi dir="ltr">4</bdi> מתאמנים בלי טסט עדכני</span> — בלי טסט אין עדכון ספים, והתוכניות שלהם רצות על נתונים ישנים: <span>');
    expect(out).toContain('<bdi dir="ltr">7</bdi> מתאמנים<span class="font-normal text-ink-400"> · הטסט האחרון של כל אחד</span>');
    expect(out).toContain('<bdi dir="ltr">20.07</bdi> · לפני 5 חודשים');
    expect(out).toContain('<bdi dir="ltr">01.12</bdi> · לפני 16 ימים');
    expect(out).toContain('דבוקה <bdi dir="ltr">1</bdi>');
    expect(out).toContain('<bdi dir="ltr">−3</bdi> שנ׳');
    expect(out).toContain('<bdi dir="ltr">±0</bdi> שנ׳');
    expect(out).toContain('aria-label="ניתוח הטסט של Dana Levi"');
    for (const s of ['לא נרשם טסט מעולם', 'הטסט היחיד לא נכלל', 'כל הטסטים לא נכללו', 'טסט לא עדכני', 'הטסט נזרק', 'אין טסט', 'בסיס', 'ללא דבוקה', 'שבץ סבב טסטים']) {
      expect(out).toContain(`>${s}<`);
    }
    expect(html('he', CASES.oneStale)).toContain('>מתאמן אחד בלי טסט עדכני</span>');
    expect(html('he', CASES.allCurrent)).toContain('>לכולם יש טסט עדכני.</p>');
    expect(html('he', CASES.empty)).toContain('טופס ההרשמה שלה, ולא דרך מסך החברים');
  });

  it.each(Object.keys(CASES))('reads in English with no Hebrew left (%s)', (name) => {
    expect(html('en', CASES[name])).not.toMatch(/[א-ת]/);
  });

  it('says the same numbers in English', () => {
    const out = html('en', full);
    expect(out).toContain('<bdi dir="ltr">4</bdi> trainees without an up-to-date test');
    expect(out).toContain('5 months ago');
    expect(out).toContain('Pack <bdi dir="ltr">1</bdi>');
    expect(out).toContain('aria-label="Analysis of Dana Levi\'s test"');
  });
});
