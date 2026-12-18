// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { PodiumProduct, PodiumRound } from '@/lib/podium/model';

/**
 * The podium store's receive + split panels (ReceivePanels.tsx) read their copy from
 * messages/{he,en}.json under `receivePanels`. Hebrew renders as before; English has none.
 */

const HEBREW = /[֐-׿]/;

vi.mock('@/components/ui', async (o) => ({
  ...(await o<Record<string, unknown>>()),
  Sheet: ({ open, children }: { open: boolean; children?: ReactNode }) => (open ? <div>{children}</div> : null),
}));
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  useApi: () => ({ data: view, error: undefined, isLoading: false, mutate: async () => {} }),
}));
vi.mock('@/components/podium/CsvDownload', () => ({ CsvDownload: ({ children }: { children: ReactNode }) => <a>{children}</a> }));

import { DistributePanel, ReceivePanel } from '@/components/podium/ReceivePanels';

// With an image, so parts.tsx's own (still Hebrew) placeholder stays out of the English check.
const products = [
  { id: 'gel', name: 'Gel', price: 10, imageUrl: '/gel.png' },
  { id: 'bar', name: 'Bar', price: 20, imageUrl: '/bar.png' },
] as unknown as PodiumProduct[];
const round = { id: 'r1', budget: 15, budgets: {} } as unknown as PodiumRound;
const view = {
  ordered: { gel: 4, bar: 2 }, received: { gel: 3, bar: 2 }, recorded: true, over: ['gel'], missingItems: 1, missingValue: 10,
  shares: {
    o1: { got: { gel: 1, bar: 1 }, missing: { gel: 1 }, orderedValue: 40, gotValue: 30, missingValue: 10, owes: 15, manual: true, deliveredAt: null },
    o2: { got: { bar: 1 }, missing: {}, orderedValue: 20, gotValue: 20, missingValue: 0, owes: 5, manual: false, deliveredAt: '2026-12-01' },
  },
};
const orders: Array<{ id: string; athleteId: string; items: Record<string, number> }> = [
  { id: 'o1', athleteId: 'a1', items: { gel: 2, bar: 1 } },
  { id: 'o2', athleteId: 'a2', items: { bar: 1 } },
];
const names = (o: { athleteId: string | null }) => (o.athleteId === 'a1' ? 'Dana' : 'Avi');

const wrap = (messages: object, locale: string, ui: ReactNode) =>
  render(<NextIntlClientProvider locale={locale} messages={messages as never} onError={() => { throw new Error('missing'); }}>{ui}</NextIntlClientProvider>);

afterEach(cleanup);

describe('ReceivePanels i18n', () => {
  it('renders the receive panel in Hebrew as before', () => {
    const { container } = wrap(he, 'he', <ReceivePanel round={round} products={products} onDone={() => {}} />);
    const text = container.textContent ?? '';
    for (const s of ['פריטים חסרים', 'שווי החוסר', 'הכול · 2', 'רק חסרים · 1', 'הוזמנו 4', 'חסר 1', 'שמירה', '✓ סיימתי · לחלוקה ›']) expect(text).toContain(s);
  });

  it('renders the split and the share editor in Hebrew as before', () => {
    const { container, getByText } = wrap(he, 'he', <DistributePanel round={round} products={products} orders={orders} names={names} />);
    const text = container.textContent ?? '';
    for (const s of ['חסר אצל רצים', 'איך מתחלק חוסר', 'חולק יותר ממה שהגיע ב-1 מוצרים.', 'נמסרו 1 מתוך 2', '2 מתוך 3 פריטים', '✎ ידני','חלקי', 'נמסר', '✓ מלא', 'רשימת אריזה (CSV)']) expect(text).toContain(s);
    fireEvent.click(getByText('Dana'));
    const sheet = container.textContent ?? '';
    for (const s of ['הזמין 2', 'מקבל 1', 'שווי מה שמקבל', 'להעביר למועדון (מעל', 'אוטומטי', '✓ נמסר · הרץ יקבל התראה מה קיבל']) expect(sheet).toContain(s);
  });

  it('has no Hebrew left in English', () => {
    const a = wrap(en, 'en', <ReceivePanel round={round} products={products} onDone={() => {}} />);
    expect(a.container.textContent).toContain('Missing items');
    expect(HEBREW.test(a.container.textContent ?? '')).toBe(false);
    cleanup();
    const b = wrap(en, 'en', <DistributePanel round={round} products={products} orders={orders} names={names} />);
    expect(b.container.textContent).toContain('2 of 3 items');
    fireEvent.click(b.getByText('Dana'));
    expect(b.container.textContent).toContain('Automatic');
    expect(HEBREW.test(b.container.textContent ?? '')).toBe(false);
  });
});
