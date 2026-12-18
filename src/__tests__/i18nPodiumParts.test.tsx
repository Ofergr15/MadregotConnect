// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { Price, ProductCard, ProductLine, Stepper } from '@/components/podium/parts';
import type { PodiumProduct } from '@/lib/podium/model';

/**
 * components/podium/parts (the Podium store's shared pieces) reads its copy from
 * messages/{he,en}.json under `podiumParts` (#156). Hebrew renders as it did before;
 * English carries no Hebrew of its own (product names are data and stay as typed).
 */

const HEBREW = /[֐-׿]/;
type Locale = 'he' | 'en';

const P = (over: Partial<PodiumProduct> = {}): PodiumProduct => ({
  id: 'g', sku: 1, barcode: 'b', name: 'GU Gel', dept: 'gel',
  url: null, imageUrl: null, price: 8, regularPrice: 9, deal: null, hidden: false, checkedAt: null, sort: 0, ...over,
});

function mount(locale: Locale, node: React.ReactNode) {
  return render(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>);
}

afterEach(cleanup);

describe('podium parts — i18n', () => {
  it('Hebrew renders the original copy', () => {
    const { container, getByLabelText } = mount('he', (
      <>
        <Stepper qty={2} onChange={() => {}} />
        <Price p={P({ price: null })} />
        <ProductCard p={P({ unavailable: true })} qty={0} onQty={() => {}} onOpen={() => {}} />
        <ProductLine p={P({ price: 12.5 })} qty={1} />
        <ProductLine p={P({ price: null })} qty={1} />
      </>
    ));
    expect(getByLabelText('פחות')).toBeTruthy();
    expect(getByLabelText('עוד אחד')).toBeTruthy();
    const text = container.textContent ?? '';
    expect(text).toContain('אין מחיר באתר');
    expect(text).toContain('אין תמונה');
    expect(text).toContain('זמנית לא זמין');
    expect(text).toContain('₪12.5 ליחידה');
    expect(text).toContain('אין מחיר');
  });

  it('English has no Hebrew left', () => {
    const { container, getByLabelText } = mount('en', (
      <>
        <Stepper qty={2} onChange={() => {}} />
        <Price p={P({ price: null })} />
        <ProductCard p={P({ unavailable: true })} qty={0} onQty={() => {}} onOpen={() => {}} />
        <ProductLine p={P({ price: 12.5, unavailable: true })} qty={1} />
      </>
    ));
    expect(getByLabelText('One less')).toBeTruthy();
    expect(getByLabelText('One more')).toBeTruthy();
    const text = container.textContent ?? '';
    expect(text).toContain('No price on the site');
    expect(text).toContain('Temporarily unavailable · ₪12.5 per unit');
    expect(HEBREW.test(container.innerHTML)).toBe(false);
  });
});
