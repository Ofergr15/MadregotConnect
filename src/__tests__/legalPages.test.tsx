// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { axeIssues } from './helpers/a11y';

// /privacy and /support: public pages App Store Connect links to (privacy policy URL, support URL).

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
    expect(isPublicPath('/support')).toBe(true);
    expect(isPublicPath('/terms')).toBe(true);
  });

  it('each answers 200 to a caller with no session or cookies', async () => {
    const pages = { '/privacy': PrivacyPage, '/support': SupportPage, '/terms': TermsPage } as const;
    for (const [path, Page] of Object.entries(pages)) {
      const res = proxy(new NextRequest(`https://madregot.app${path}`));
      expect(res.status, path).toBe(200);
      expect(res.headers.get('location'), path).toBeNull();
      const v = render(await Page(sp()));
      expect(v.getByRole('heading', { level: 1 }).textContent).toBeTruthy();
      cleanup();
    }
  });

  it('every page is marked טיוטה at the top until the owner approves the wording', async () => {
    for (const Page of [PrivacyPage, SupportPage, TermsPage]) {
      const v = render(await Page(sp('he')));
      const note = v.getByTestId('legal-draft');
      expect(note.textContent).toMatch(/^טיוטה/);
      expect(note.compareDocumentPosition(v.getByRole('heading', { level: 1 })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      cleanup();
    }
  });

  it('terms link to the privacy policy', async () => {
    const v = render(await TermsPage(sp('he')));
    expect(v.getByRole('link', { name: he.legalPages.terms.privacyLink }).getAttribute('href')).toBe('/privacy?lang=he');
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
    for (const page of ['privacy', 'support', 'terms'] as const) {
      const h = he.legalPages[page] as Copy;
      const e = en.legalPages[page] as Copy;
      expect(e.sections.map((s) => [!!s.body, s.items?.length ?? 0])).toEqual(h.sections.map((s) => [!!s.body, s.items?.length ?? 0]));
    }
  });

  it('English copy has no Hebrew except the language switch; Hebrew copy passes the house lint', () => {
    for (const page of ['privacy', 'support', 'terms'] as const) {
      const e = en.legalPages[page] as Copy & Record<string, unknown>;
      expect(strings(e).filter((s) => HEB.test(s) && s !== e.switchTo)).toEqual([]);
      const h = he.legalPages[page] as Copy & Record<string, unknown>;
      expect(strings(h).flatMap((s) => lintHebrewCopy(s))).toEqual([]);
    }
  });

  it('the policy names both location uses, that race sharing is foreground-only (1.0 ships no Always), the providers and the deletion path', () => {
    const p = en.legalPages.privacy as Copy;
    const text = strings(p as Copy & Record<string, unknown>).join(' ');
    expect(text).toMatch(/near me/);
    // 1.0 builds with RACE_HUB_BACKGROUND_LOCATION = NO: no Always prompt, so the policy must not describe one.
    expect(text).not.toMatch(/"Always"/);
    expect(text).toMatch(/While Using the App/);
    expect(text).toMatch(/Sentry/);
    expect(text).toMatch(/24 hours after the race window/);
    expect(text).toMatch(/Delete account/);
    expect(text).toMatch(/no tracking/);
  });

  it('has no axe issues', async () => {
    const v = render(await PrivacyPage(sp('en')));
    expect(await axeIssues(v.container)).toEqual([]);
  });
});
