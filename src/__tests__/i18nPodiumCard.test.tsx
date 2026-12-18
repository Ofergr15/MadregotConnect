// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const resp = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('@/lib/api', () => ({ useApi: () => ({ data: resp.value }) }));

import { PodiumCard } from '@/components/podium/PodiumCard';

const HEBREW = /[֐-׿]/;
const future = new Date(Date.now() + 3 * 86400_000).toISOString();

function mount(locale: 'he' | 'en') {
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <PodiumCard />
    </NextIntlClientProvider>,
  );
}

afterEach(cleanup);

describe('PodiumCard — i18n', () => {
  it('open round with no order: Hebrew keeps the original copy, English has no Hebrew chrome', () => {
    resp.value = { round: { id: 'r1', title: 'Round', state: 'open', audience: 'core', opensAt: future, locksAt: future, budget: 0 }, products: [], order: null };
    expect(mount('he').container.textContent).toContain('להזמנה ›');
    cleanup();
    const text = mount('en').container.textContent ?? '';
    expect(text).toContain('Order ›');
    expect(text).toContain('Core squad');
    expect(text).toContain('You can order until');
  });

  it('locked round with an order: English summary pluralises', () => {
    resp.value = { round: { id: 'r1', title: 'Round', state: 'locked', audience: 'all', opensAt: future, locksAt: future, budget: 0 }, products: [{ id: 'a', name: 'GU Gel', price: 8, imageUrl: null }], order: { items: { a: 1 }, submittedAt: future, approval: null } };
    const text = mount('en').container.textContent ?? '';
    expect(text).toContain('1 item');
    expect(text).toContain('1 product');
    expect(text).toContain('Closed');
    expect(HEBREW.test(text.replace(/\d+ \S+/g, ''))).toBe(false);
  });
});
