// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { axeIssues } from './helpers/a11y';

// /privacy, /terms and /support: public pages App Store Connect links to (privacy policy URL, support URL)
// and the native app opens (T69 LegalLinks: https://www.madregot.app/{privacy,terms}?lang={he,en}).

let cookieLocale = 'he';
vi.mock('@/i18n/locale', () => ({ getLocaleFromCookie: async () => cookieLocale }));

const { default: PrivacyPage } = await import('@/app/privacy/page');
const { default: SupportPage } = await import('@/app/support/page');
const { default: TermsPage } = await import('@/app/terms/page');
const { proxy } = await import('@/proxy');
const { NextRequest } = await import('next/server');
const { isPublicPath } = await import('@/lib/public-paths');
const { lintHebrewCopy } = await import('@/lib/i18n/he-copy-lint');

afterEach(() => { cleanup(); cookieLocale = 'he'; });

const sp = (lang?: string) => ({ searchParams: Promise.resolve(lang ? { lang } : {}) });
const HEB = /[֐-׿]/;

type Copy = { sections: Array<{ title: string; body?: string; items?: string[] }> };
const strings = (c: Copy & Record<string, unknown>) => [
  ...Object.values(c).filter((v): v is string => typeof v === 'string'),
  ...c.sections.flatMap((s) => [s.title, s.body ?? '', ...(s.items ?? [])]),
];

describe('legal pages', () => {
  it('are public: no sign-in, no maintenance cover', () => {
    expect(isPublicPath('/privacy')).toBe(true);
    expect(isPublicPath('/terms')).toBe(true);
    expect(isPublicPath('/support')).toBe(true);
  });

  // Every URL the native app and App Store Connect open, exactly as they open it.
  const APP_URLS = ['/privacy?lang=he', '/privacy?lang=en', '/terms?lang=he', '/terms?lang=en', '/support'];
  const PAGES = { privacy: PrivacyPage, terms: TermsPage, support: SupportPage } as const;

  it.each(APP_URLS)('middleware lets %s through signed out: no redirect, no 404', (url) => {
    const r = proxy(new NextRequest(new URL(url, 'https://www.madregot.app')));
    expect(r.headers.get('x-middleware-next')).toBe('1');
    expect(r.status).toBe(200);
    expect(r.headers.get('location')).toBeNull();
    expect(isPublicPath(new URL(url, 'https://x.test').pathname)).toBe(true);
  });

  it.each(APP_URLS)('%s renders without a session, in the language asked for', async (url) => {
    const u = new URL(url, 'https://www.madregot.app');
    const page = u.pathname.slice(1) as keyof typeof PAGES;
    const lang = u.searchParams.get('lang') ?? undefined;
    const v = render(await PAGES[page](sp(lang)));
    const want = lang === 'en' ? en : he;
    expect(v.getByTestId(`legal-${page}`).getAttribute('dir')).toBe(lang === 'en' ? 'ltr' : 'rtl');
    expect(v.getByRole('heading', { level: 1 }).textContent).toBe(want.legalPages[page].title);
  });

  it('/terms is marked as a draft at the top, in both languages, until the owner approves it', async () => {
    for (const lang of ['he', 'en'] as const) {
      const v = render(await TermsPage(sp(lang)));
      const banner = v.getByTestId('legal-draft');
      expect(banner.textContent).toMatch(lang === 'he' ? /טיוטה/ : /Draft/);
      // Above the title, not buried in the text.
      expect(banner.compareDocumentPosition(v.getByRole('heading', { level: 1 })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(v.getByRole('link', { name: (lang === 'he' ? he : en).legalPages.terms.privacyLink }).getAttribute('href')).toBe(`/privacy?lang=${lang}`);
      cleanup();
    }
    // The approved pages carry no draft banner.
    expect(render(await PrivacyPage(sp('he'))).queryByTestId('legal-draft')).toBeNull();
  });

  it('Hebrew by default (cookie), English by ?lang=en whatever the cookie says', async () => {
    const heView = render(await PrivacyPage(sp()));
    expect(heView.getByTestId('legal-privacy').getAttribute('dir')).toBe('rtl');
    expect(heView.getByRole('heading', { level: 1 }).textContent).toBe(he.legalPages.privacy.title);
    cleanup();
    cookieLocale = 'he';
    const enView = render(await PrivacyPage(sp('en')));
    expect(enView.getByTestId('legal-privacy').getAttribute('dir')).toBe('ltr');
    expect(enView.getByRole('heading', { level: 1 }).textContent).toBe('Privacy Policy');
    expect(enView.getByRole('link', { name: 'עברית' }).getAttribute('href')).toBe('/privacy?lang=he');
    cleanup();
    cookieLocale = 'en';
    expect(render(await SupportPage(sp())).getByRole('heading', { level: 1 }).textContent).toBe('Support');
  });

  it('show the club contact as a mailto link, and support links to the policy', async () => {
    const v = render(await SupportPage(sp('he')));
    const mail = v.getByRole('link', { name: 'madregot.club@gmail.com' });
    expect(mail.getAttribute('href')).toBe('mailto:madregot.club@gmail.com');
    expect(v.getByRole('link', { name: he.legalPages.support.privacyLink }).getAttribute('href')).toBe('/privacy?lang=he');
  });

  it('he and en say the same things: same sections, same number of points', () => {
    for (const page of ['privacy', 'terms', 'support'] as const) {
      const h = he.legalPages[page] as Copy;
      const e = en.legalPages[page] as Copy;
      expect(e.sections.map((s) => [!!s.body, s.items?.length ?? 0])).toEqual(h.sections.map((s) => [!!s.body, s.items?.length ?? 0]));
    }
  });

  it('English copy has no Hebrew except the language switch; Hebrew copy passes the house lint', () => {
    for (const page of ['privacy', 'terms', 'support'] as const) {
      const e = en.legalPages[page] as Copy & Record<string, unknown>;
      expect(strings(e).filter((s) => HEB.test(s) && s !== e.switchTo)).toEqual([]);
      const h = he.legalPages[page] as Copy & Record<string, unknown>;
      expect(strings(h).flatMap((s) => lintHebrewCopy(s))).toEqual([]);
    }
  });

  it('the policy names both location uses, the background reason and the deletion path', () => {
    const p = en.legalPages.privacy as Copy;
    const text = strings(p as Copy & Record<string, unknown>).join(' ');
    expect(text).toMatch(/near me/);
    expect(text).toMatch(/Always/);
    expect(text).toMatch(/blue location indicator/);
    expect(text).toMatch(/24 hours after the race window/);
    expect(text).toMatch(/Delete account/);
    expect(text).toMatch(/no tracking/);
  });

  it('has no axe issues', async () => {
    const v = render(await PrivacyPage(sp('en')));
    expect(await axeIssues(v.container)).toEqual([]);
    cleanup();
    const t = render(await TermsPage(sp('he')));
    expect(await axeIssues(t.container)).toEqual([]);
  });
});
