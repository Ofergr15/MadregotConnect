// @vitest-environment happy-dom
import type { ReactNode } from 'react';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}) }));
vi.mock('@/components/ui', () => ({
  Sheet: ({ open, title, children }: { open: boolean; title: string; children: ReactNode }) =>
    open ? <div><h2>{title}</h2>{children}</div> : null,
}));

import { TestAnalysisSheet } from '@/components/academy/TestAnalysisSheet';

const HEBREW = /[\u0590-\u05FF]/;

/** An approved, sent-then-edited analysis with every optional note on, so every string renders. */
const response = (over: Record<string, unknown> = {}) => ({
  test: {
    id: 't1', athleteId: 'a1', name: 'Dana Levi', date: '2026-12-01',
    protocol: '30min', durationSec: 1800, distanceM: 6420, avgHr: 168, excludedReason: null,
  },
  currentBandId: 'b1',
  derived: {
    thresholdPaceSec: 280, thresholdAdjusted: true, avgHrBpm: 168, easyPaceSec: 340,
    intervalPaceSec: 260, implausible: true,
    predictions: [{ distanceM: 5000, sec: 1300 }, { distanceM: 21097, sec: 5900 }, { distanceM: 42195, sec: 12500 }, { distanceM: 800, sec: 160 }],
  },
  draftSummary: 'draft',
  previousPaceSec: null,
  bands: [{ id: 'b1', bandNumber: 3, name: 'x', goal: null, paceProfile: {} }],
  recommendation: { bandId: 'b1', bandNumber: 3, reason: null, gapSec: 0 },
  analysis: {
    id: 'an1', approved: { thresholdPaceSec: 280 }, bandId: 'b1', summary: 'stored', status: 'approved',
    approvedAt: '2026-12-02', sentAt: '2026-12-03T10:00:00Z', sentSummary: 'older',
  },
  tableMissing: false,
  deliveryMissing: true,
  ...over,
});

let body: unknown;
beforeEach(() => {
  body = response();
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => body })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const show = async (locale: 'he' | 'en', expectText: string) => {
  const view = render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <TestAnalysisSheet open onOpenChange={() => {}} testId="t1" />
    </NextIntlClientProvider>,
  );
  await waitFor(() => expect(view.container.textContent).toContain(expectText));
  return view.container;
};

describe('TestAnalysisSheet copy', () => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(en.testAnalysisSheet).sort()).toEqual(Object.keys(he.testAnalysisSheet).sort());
  });

  it('shows the Hebrew screen unchanged', async () => {
    const container = await show('he', 'ספים שנגזרו מהטסט');
    const text = container.textContent ?? '';
    for (const s of [
      'ניתוח טסט', 'אושר', 'ק"מ', 'קצב ממוצע', 'דופק ממוצע',
      'הקצב שיוצא מהטסט הזה לא נראה אפשרי.',
      'הטסט הזה קצר או ארוך משמעותית מ-30 דקות, ולכן הסף חושב כשווה-ערך למאמץ של 30 דקות.',
      'עריכה', 'סף אנאירובי (קצב)', 'דופק ממוצע בטסט', 'קצב אירובי קל', 'קצב אינטרוולים',
      '5 ק"מ', 'חצי מרתון', 'מרתון', '800 מ׳', 'מחושב', 'מהשעון', 'נגזר', 'תחזית',
      'דופק הסף הוא הממוצע של 20 הדקות האחרונות',
      'המלצת שיבוץ: דבוקה 3', '— לפי הסף שנמדד.',
      'שיבוץ', 'סיכום למתאמן — טיוטה', 'שמירת טיוטה', 'אשר ושבץ',
      'המתאמן לא מקבל כלום עד שליחה.', 'שליחה למתאמן', 'נשלח 2026-12-03',
      'למתאמן יש גרסה מוקדמת יותר',
      'מיגרציה 114 עוד לא הורצה, ולכן שליחה תתבצע אבל לא תירשם כאן.',
      'שליחה חוזרת עם הנוסח המעודכן', 'הסיכום נשלח לשרשור האקדמיה של המתאמן',
    ]) {
      expect(text).toContain(s);
    }
    expect(container.querySelector('b bdi[dir="ltr"]')?.textContent).toBe('3');
    expect(container.querySelector('[aria-label="סיכום למתאמן"]')).not.toBeNull();
  });

  it('says which kind of missing recommendation it is, in Hebrew', async () => {
    body = response({ recommendation: { bandId: null, bandNumber: null, reason: 'bands_have_no_paces', gapSec: null } });
    const container = await show('he', 'אין המלצה אוטומטית.');
    expect(container.querySelector('b')?.textContent).toBe('אין המלצה אוטומטית.');
    cleanup();
    body = response({ recommendation: { bandId: null, bandNumber: null, reason: 'no_bands', gapSec: null } });
    await show('he', 'אין דבוקות מוגדרות, אז אין מה להמליץ.');
  });

  it('names migration 113 when the table is missing', async () => {
    body = { tableMissing: true };
    const container = await show('he', 'טבלת הניתוחים עוד לא הוקמה במסד הנתונים.');
    expect(container.textContent).toContain('צריך להריץ את מיגרציה 113.');
    expect(container.querySelector('bdi[dir="ltr"]')?.textContent).toBe('113');
  });

  it('speaks English with no Hebrew left on the screen', async () => {
    const container = await show('en', 'Thresholds derived from the test');
    const text = container.textContent ?? '';
    expect(text).toContain('Recommended: band 3');
    expect(text).toContain('Half marathon');
    expect(text.replace('Dana Levi', '')).not.toMatch(HEBREW);
    for (const el of container.querySelectorAll('[aria-label],[placeholder]')) {
      expect(el.getAttribute('aria-label') ?? '').not.toMatch(HEBREW);
      expect(el.getAttribute('placeholder') ?? '').not.toMatch(HEBREW);
    }
  });
});
