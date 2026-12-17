// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}) }));

import { LocaleSwitcher } from '@/components/LocaleSwitcher';

// The app renders in the NEXT_LOCALE cookie's locale (src/i18n/request.ts),
// so the cookie and the provider's locale always agree.
async function show(locale: 'he' | 'en') {
  document.cookie = `NEXT_LOCALE=${locale};path=/`;
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <LocaleSwitcher />
      </NextIntlClientProvider>,
    );
  });
  return document.querySelector('button')!;
}

describe('LocaleSwitcher copy', () => {
  afterEach(() => cleanup());

  it('offers English from the Hebrew app, as before the strings moved', async () => {
    const button = await show('he');
    expect(button.textContent).toBe('EN');
    expect(button.getAttribute('title')).toBe('Switch to English');
  });

  it('offers Hebrew from the English app, as before the strings moved', async () => {
    const button = await show('en');
    expect(button.textContent).toBe('עב');
    expect(button.getAttribute('title')).toBe('עבור לעברית');
  });
});
