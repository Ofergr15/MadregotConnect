// @vitest-environment happy-dom
/**
 * Q-174: the phone on /academy-register is optional (App Store 5.1.1(v), like #920 for U21).
 * Empty goes through on the page and at the route (academyRegisterRoute.test.ts); a typed
 * number is still checked, and the label says "optional" in both languages.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import Page from '@/app/academy-register/page';
import { phoneProblem } from '@/lib/academy/intake';

const renderPage = (locale: 'he' | 'en' = 'he') => render(
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>,
);

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  window.history.replaceState(null, '', '/academy-register');
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    if (url.startsWith('/api/academy/registration')) return Promise.resolve(json({ open: true, canRegister: true }));
    return Promise.reject(new Error(`unexpected fetch ${url}`));
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function flush() {
  await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
}
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label, { exact: false }), { target: { value } });

async function fillFirstPage(phone: string) {
  await flush();
  type('שם פרטי', 'Dana');
  type('שם משפחה', 'Levi');
  type('אימייל', 'dana@example.com');
  if (phone) type('מספר נייד', phone);
  fireEvent.click(screen.getAllByRole('radio')[0]);
  fireEvent.click(screen.getByRole('button', { name: 'המשך' }));
  await flush();
}

describe('phoneProblem', () => {
  it('passes missing, blank and the usual ways a number is written', () => {
    for (const ok of [undefined, null, '', '   ', '0501234567', '050-123-4567', '03 123 4567', '+972 50 123 4567', '972501234567', '501234567', '(050) 1234567', '+44 20 7946 0958']) {
      expect(phoneProblem(ok), String(ok)).toBeNull();
    }
  });
  it('refuses what is not a phone number', () => {
    for (const bad of ['abc', '123', '050-12', '05012345678901', 'dana@example.com', '+12', 501234567, {}, true]) {
      expect(phoneProblem(bad), String(bad)).toBe('invalid');
    }
  });
});

describe('/academy-register phone field', () => {
  it('moves on with the phone left empty', async () => {
    renderPage();
    await fillFirstPage('');
    expect(screen.getByText('קצת עליך')).toBeTruthy();
  });

  it('stops on a typed number that is not one, in the form\'s words', async () => {
    renderPage();
    await fillFirstPage('12ab');
    expect(screen.queryByText('קצת עליך')).toBeNull();
    expect(screen.getByText(he.academyRegister.phoneInvalid)).toBeTruthy();
    expect(screen.getByLabelText('מספר נייד', { exact: false }).getAttribute('aria-invalid')).toBe('true');
  });

  it('moves on with a valid number', async () => {
    renderPage();
    await fillFirstPage('050-1234567');
    expect(screen.getByText('קצת עליך')).toBeTruthy();
  });

  it('labels the field optional, without the required star (he)', async () => {
    renderPage('he');
    await flush();
    const label = screen.getByText('מספר נייד', { exact: false }).closest('span')!;
    expect(label.textContent).toBe('מספר נייד (לא חובה)');
    expect(label.textContent).not.toContain('*');
  });

  it('labels the field optional in English', async () => {
    renderPage('en');
    await flush();
    expect(screen.getByText('(optional)', { exact: false }).textContent).toContain('optional');
    expect(en.academyRegister.phoneOptional).toBe('optional');
  });

  it('keeps he and en at parity for the phone copy', () => {
    expect(Object.keys(he.academyRegister).sort()).toEqual(Object.keys(en.academyRegister).sort());
    expect(en.academyRegister.phoneInvalid).not.toMatch(/[֐-׿]/);
  });
});
