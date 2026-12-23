import { afterEach, describe, expect, it } from 'vitest';
import { ORDER_STATUSES, MAILED_STATUSES, isOrderStatus } from '@/lib/store/order-statuses';
import { SIGNIN_PARAM, consumeSigninFlag, loginRedirectTarget } from '@/lib/auth/login-link';
import { AASA, AASA_APP_ID } from '@/lib/apple/aasa';
import { helpWhatsAppHref } from '@/lib/help-whatsapp';
import { academyShareMetadata } from '@/lib/academy/share-metadata';

describe('order-statuses', () => {
  it('recognises exactly the CHECK-constraint statuses', () => {
    for (const s of ORDER_STATUSES) expect(isOrderStatus(s)).toBe(true);
    for (const v of ['PAID', '', 'shipped', null, undefined, 1, {}]) expect(isOrderStatus(v)).toBe(false);
  });
  it('never mails a brand-new pending_payment order', () => {
    expect(MAILED_STATUSES).not.toContain('pending_payment');
    for (const s of MAILED_STATUSES) expect(isOrderStatus(s)).toBe(true);
  });
});

describe('login-link', () => {
  it('forwards to the landing page with the sign-in flag', () => {
    expect(loginRedirectTarget('')).toBe(`/?${SIGNIN_PARAM}=1`);
  });
  it('keeps other params such as a post-login target', () => {
    const t = loginRedirectTarget('?next=%2Fdashboard');
    const p = new URLSearchParams(t.slice(2));
    expect(p.get('next')).toBe('/dashboard');
    expect(p.get(SIGNIN_PARAM)).toBe('1');
  });
  it('consumeSigninFlag reports the flag and strips only it', () => {
    expect(consumeSigninFlag('?signin=1&next=%2Ffeed')).toEqual({ open: true, rest: '/?next=%2Ffeed' });
    expect(consumeSigninFlag('?signin=1')).toEqual({ open: true, rest: '/' });
  });
  it('does not open for a missing or non-1 flag', () => {
    expect(consumeSigninFlag('')).toEqual({ open: false, rest: '/' });
    expect(consumeSigninFlag('?signin=0&a=b')).toEqual({ open: false, rest: '/?a=b' });
  });
});

describe('aasa', () => {
  it('serves one app id and only the documented paths', () => {
    const [detail] = AASA.applinks.details;
    expect(detail.appIDs).toEqual([AASA_APP_ID]);
    expect(detail.components.map((c) => c['/'])).toEqual([
      '/join/*',
      '/academy-register*',
      '/feed',
      '/feed',
      '/dashboard/activities/?*',
      '/open',
    ]);
  });
  it('only claims /feed together with a query key, so a bare /feed stays in the browser', () => {
    const feed = AASA.applinks.details[0].components.filter((c) => c['/'] === '/feed');
    expect(feed).toHaveLength(2);
    for (const c of feed) expect('?' in c && Object.keys(c['?']).length).toBeGreaterThan(0);
  });
  it('claims no webcredentials', () => {
    expect(Object.keys(AASA)).toEqual(['applinks']);
  });
});

describe('helpWhatsAppHref', () => {
  const old = process.env.NEXT_PUBLIC_HELP_WHATSAPP;
  afterEach(() => {
    if (old === undefined) delete process.env.NEXT_PUBLIC_HELP_WHATSAPP;
    else process.env.NEXT_PUBLIC_HELP_WHATSAPP = old;
  });
  it('is null when the number is unset or empty', () => {
    delete process.env.NEXT_PUBLIC_HELP_WHATSAPP;
    expect(helpWhatsAppHref('hi')).toBeNull();
    process.env.NEXT_PUBLIC_HELP_WHATSAPP = '';
    expect(helpWhatsAppHref('hi')).toBeNull();
  });
  it('builds a wa.me link with the text URL-encoded', () => {
    process.env.NEXT_PUBLIC_HELP_WHATSAPP = '15550100';
    expect(helpWhatsAppHref('a b&c=שלום')).toBe(
      `https://wa.me/15550100?text=${encodeURIComponent('a b&c=שלום')}`,
    );
  });
});

describe('academyShareMetadata', () => {
  it('sets its own og/twitter block so the root layout preview is not inherited', () => {
    const m = academyShareMetadata('T', 'D');
    expect(m.title).toBe('T');
    expect(m.description).toBe('D');
    expect(m.openGraph).toMatchObject({ title: 'T', description: 'D', siteName: 'Madregot Academy', locale: 'he_IL' });
    expect(m.twitter).toMatchObject({ title: 'T', description: 'D' });
  });
});
