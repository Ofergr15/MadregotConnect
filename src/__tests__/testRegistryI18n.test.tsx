// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { Registry, RegistryRow } from '@/lib/academy/tests';

vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}), useApi: () => ({ data: undefined }) }));

import { RegistryList } from '@/components/academy/TestRegistry';

const row = (over: Partial<RegistryRow>): RegistryRow => ({
  athleteId: 'a', name: 'Dana Levi', bandNumber: 1, lastTestDate: '2026-09-14', lastTestId: 't1',
  lastPaceSec: 240, deltaSec: -5, direction: 'improved', ageDays: 10, excludedCount: 0, overdue: false,
  ...over,
});

const REGISTRY: Registry = {
  rows: [
    row({ athleteId: 'a1', name: 'Avi Cohen', lastTestDate: null, lastTestId: null, lastPaceSec: null, deltaSec: null, direction: null, ageDays: null, overdue: true }),
    row({ athleteId: 'a2', name: 'Tamar Gold', bandNumber: 2, lastTestDate: '2026-05-01', ageDays: 140, deltaSec: null, direction: null, overdue: true }),
    row({ athleteId: 'a3', name: 'Dana Levi', bandNumber: null, lastTestDate: null, lastTestId: null, lastPaceSec: null, deltaSec: null, direction: null, ageDays: null, excludedCount: 1, overdue: true }),
    row({ athleteId: 'a4', name: 'Noa Bar' }),
  ],
  summary: { improved: 1, same: 0, regressed: 0, noDelta: 3, overdue: 3, neverTested: 2 },
  byBand: [
    { bandNumber: 1, athletes: 2, averageDeltaSec: -5, direction: 'improved' },
    { bandNumber: 2, athletes: 1, averageDeltaSec: null, direction: null },
    { bandNumber: null, athletes: 1, averageDeltaSec: null, direction: null },
  ],
};

const show = (locale: 'he' | 'en', registry: Registry = REGISTRY) =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <RegistryList registry={registry} onStartRound={() => {}} onAnalyse={() => {}} />
    </NextIntlClientProvider>,
  );

const expandRows = (container: HTMLElement) =>
  fireEvent.click(container.querySelector('button[aria-expanded]')!);

afterEach(() => cleanup());

describe('TestRegistry copy', () => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(en.testRegistry).sort()).toEqual(Object.keys(he.testRegistry).sort());
  });

  it('shows the Hebrew registry unchanged', () => {
    const { container } = show('he');
    expandRows(container);
    const text = container.textContent ?? '';
    for (const s of ['שיפרו', 'ללא שינוי', 'נסיגה', 'טרם נמדד', 'מתאמנים בלי טסט עדכני',
      ' — בלי טסט אין עדכון ספים, והתוכניות שלהם רצות על נתונים ישנים:', 'שבץ סבב טסטים',
      'מתאמנים · הטסט האחרון של כל אחד', 'אין טסט', 'טסט לא עדכני', 'הטסט נזרק', 'לא נרשם טסט מעולם',
      'הטסט היחיד לא נכלל', 'לפני 10 ימים', 'לפני 5 חודשים', 'בסיס', 'ניתוח', 'לפי דבוקה',
      'שיפור ממוצע', 'דבוקה 2', 'ללא דבוקה', 'טרם', '−5 שנ׳']) {
      expect(text).toContain(s);
    }
    expect(container.querySelector('[aria-label="ניתוח הטסט של Noa Bar"]')).not.toBeNull();
    // The counts stay isolated left-to-right inside the Hebrew sentence.
    const bold = container.querySelector('span.font-bold');
    expect(bold?.querySelector('bdi')?.getAttribute('dir')).toBe('ltr');
    expect(bold?.textContent).toBe('3 מתאמנים בלי טסט עדכני');
  });

  it('shows the empty roster and the all-current line in Hebrew', () => {
    const { container } = show('he', { rows: [], summary: REGISTRY.summary, byBand: [] });
    expect(container.textContent).toContain('אין אף מתאמן באקדמיה.');
    expect(container.textContent).toContain('עד שמישהו נרשם, גם הגרף וגם המרשם יישארו ריקים.');
    cleanup();
    const one = show('he', { rows: [row({})], summary: { ...REGISTRY.summary, overdue: 0 }, byBand: [] });
    expect(one.container.textContent).toContain('לכולם יש טסט עדכני.');
    expect(one.container.textContent).toContain('מתאמן אחד · הטסט האחרון של כל אחד');
  });

  it('speaks English with no Hebrew left on the screen', () => {
    const { container } = show('en');
    expandRows(container);
    const text = container.textContent ?? '';
    expect(text).toContain('3 trainees without a current test');
    expect(text).toContain('Schedule a test round');
    expect(text).toContain('5 months ago');
    expect(text).toContain('10 days ago');
    expect(text).toContain('Pack 2');
    expect(text).not.toMatch(/[\u05d0-\u05ea]/);
    const attrs = [...container.querySelectorAll('[aria-label]')]
      .map((n) => n.getAttribute('aria-label') ?? '').join(' ');
    expect(attrs).toContain("Analysis of Noa Bar's test");
    expect(attrs).not.toMatch(/[\u05d0-\u05ea]/);
    cleanup();
    const empty = show('en', { rows: [], summary: REGISTRY.summary, byBand: [] });
    expect(empty.container.textContent).toContain('There are no trainees in the academy.');
    expect(empty.container.textContent).not.toMatch(/[\u05d0-\u05ea]/);
  });
});
