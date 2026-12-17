import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

// /api/admin/partner-orders, as the "partners" tab of מדרגות במספרים reads it.
const ORDER = { partner: 'Brooks', via: 'Shoes.co', amount: 450, order_number: 'A-1', ordered_at: '2026-11-03T10:00:00Z' };
const API = {
  count: 3, total: 1200, avg: 400, since: '2026-10-05T10:00:00Z',
  months: [{ month: '2026-10', count: 2, amount: 750 }, { month: '2026-11', count: 1, amount: 450 }],
  orders: [ORDER],
  partners: [{ partner: 'Brooks', count: 2, via: 'Shoes.co' }, { partner: 'Garmin', count: 1, via: null }],
  recent: [ORDER],
};

vi.mock('@/lib/api', () => ({ useApi: () => ({ data: API }), apiHeaders: async () => ({}) }));
// The order sheet is closed on first render; keep the portal out of the static markup.
vi.mock('@/components/ui', () => ({
  EmptyState: ({ title, description }: { title: string; description?: string }) => <div>{title}|{description}</div>,
  SkeletonList: () => null,
  Sheet: () => null,
}));

const { Partners } = await import('@/components/club-numbers/Partners');

const html = (locale: 'he' | 'en') => renderToStaticMarkup(
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
    <Partners />
  </NextIntlClientProvider>,
);
const text = (s: string) => s.replace(/<[^>]+>/g, '');

describe('Partners copy', () => {
  it('reads in Hebrew exactly as it did before', () => {
    const out = text(html('he'));
    for (const s of [
      'רכישות שהמדרגות הביאו · מאז אוקטובר 2026', 'הזמנות עם הקוד', 'סל ממוצע', 'הזמנות החודש',
      'הזמנות וכסף לפי חודש', 'השיא: אוק׳ 2026 — 2 הזמנות, ₪750', 'נובמבר 2026', 'סכום',
      'סכום הרכישות', 'מספר הזמנות', 'השותפים', 'מאיפה מגיע המידע',
      '2 הזמנות דרך Shoes.co · דיווח אוטומטי', '1 הזמנות · דיווח אוטומטי', 'מחובר',
      'SAYSKY · Podium · LIFT · Alpha Sport · PhysyoutLV · וולנס', 'לא שולחים דיווח למייל', 'אין מידע',
      'הזמנות אחרונות', 'ייצוא ל-CSV', 'מתעדכן מהמייל של המועדון · כל ההזמנות בקובץ', '03.11.26',
    ]) {
      expect(out).toContain(s);
    }
    expect(html('he')).toContain('aria-label="נוב׳ 2026"');
  });

  it('reads in English with no Hebrew left', () => {
    const out = text(html('en'));
    for (const s of [
      'Purchases Madregot brought · since October 2026', 'Orders with the code', 'Orders this month',
      'Best: Oct 2026 — 2 orders, ₪750', 'November 2026', '2 orders via Shoes.co · automatic report',
      '1 orders · automatic report', 'PhysyoutLV · Wellness', 'Export to CSV', '03/11/26',
    ]) {
      expect(out).toContain(s);
    }
    expect(html('en')).not.toMatch(/[֐-׿]/);
  });

  it('every key the component names exists in both files, and nothing else', () => {
    const src = readFileSync(join(__dirname, '..', 'components/club-numbers/Partners.tsx'), 'utf8');
    const keys = new Set([
      ...[...src.matchAll(/\bt(?:\.rich)?\('(\w+)'/g)].map((m) => m[1]),
      // Built from the month number rather than a literal t('…') call.
      ...Array.from({ length: 12 }, (_, i) => `monLong_${i + 1}`),
    ]);
    const sorted = (o: object) => Object.keys(o).sort();
    expect([...keys].sort()).toEqual(sorted(he.clubPartners));
    expect([...keys].sort()).toEqual(sorted(en.clubPartners));
  });

  it('keeps the namespace in alphabetical order', () => {
    for (const ns of [he.clubPartners, en.clubPartners]) {
      expect(Object.keys(ns)).toEqual(Object.keys(ns).sort());
    }
  });
});
