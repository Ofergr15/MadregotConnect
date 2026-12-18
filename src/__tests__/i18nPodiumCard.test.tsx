// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

/**
 * PodiumCard's copy lives under `podiumCard` in messages/{he,en}.json. Hebrew renders as
 * before; English carries the same stages, counts and calls to action.
 */

const { api } = vi.hoisted(() => ({ api: { data: undefined as unknown } }));
vi.mock('@/lib/api', () => ({ useApi: () => ({ data: api.data }) }));

import { PodiumCard } from '@/components/podium/PodiumCard';

const future = new Date(Date.now() + 5 * 86_400_000).toISOString();
const past = new Date(Date.now() - 86_400_000).toISOString();
const products = [
  { id: 'a', name: 'GU Gel', price: 10, imageUrl: 'https://x/a.png' },
  { id: 'b', name: 'Beet It Shot', price: 15, imageUrl: 'https://x/b.png' },
];
const round = (state: string) => ({ id: 'r1', title: 'Round', state, audience: 'core', opensAt: past, locksAt: future, budget: 1000 });

function show(locale: 'he' | 'en', data: unknown) {
  api.data = data;
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <PodiumCard where="feed" />
    </NextIntlClientProvider>,
  ).container.textContent ?? '';
}

afterEach(() => { cleanup(); api.data = undefined; });

describe('PodiumCard i18n', () => {
  it('open round, no order: the order call to action', () => {
    expect(show('he', { round: round('open'), products, order: null })).toContain('להזמנה ›');
    cleanup();
    const text = show('en', { round: round('open'), products, order: null });
    expect(text).toContain('You can order until');
    expect(text).toContain('Order ›');
  });

  it('order in progress: summary of items and products', () => {
    const data = { round: round('open'), products, order: { items: { a: 2, b: 1 }, submittedAt: null, approval: null } };
    const heText = show('he', data);
    expect(heText).toContain('🛒 ההזמנה בתהליך');
    expect(heText).toContain('3 פריטים · 2 מוצרים');
    expect(heText).toContain('להמשיך להזמנה ›');
    cleanup();
    const enText = show('en', data);
    expect(enText).toContain('🛒 Order in progress');
    expect(enText).toContain('3 items · 2 products');
    expect(enText).toContain('Continue your order ›');
  });

  it('submitted over budget, and a locked round', () => {
    const order = { items: { a: 2 }, submittedAt: past, approval: null };
    const over = { round: { ...round('open'), budget: 5 }, products, order };
    expect(show('he', over)).toContain('מעל התקציב ב-₪15 · אפשר לערוך עד');
    cleanup();
    const enText = show('en', over);
    expect(enText).toContain('✓ Done');
    expect(enText).toContain('Over budget by ₪15 · You can edit until');
    expect(enText).toContain('View and edit ›');
    cleanup();
    const locked = show('en', { round: round('locked'), products, order });
    expect(locked).toContain("It can't be changed.");
    expect(locked).toContain('Details ›');
  });
});
