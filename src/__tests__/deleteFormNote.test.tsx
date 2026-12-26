// @vitest-environment happy-dom
// `self_delete_form_note` on the website: one line after a request to delete the account, and nothing while it is off.
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

let on = false;
vi.mock('@/lib/features/use-feature', () => ({ useFeature: (k: string) => on && k === 'self_delete_form_note' }));
const { DeleteFormNote } = await import('@/components/profile/DeleteFormNote');

const show = async (locale: 'he' | 'en') => {
  await act(async () => { render(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem"><DeleteFormNote /></NextIntlClientProvider>); });
  return document.body.textContent ?? '';
};
afterEach(() => { cleanup(); on = false; });

describe('DeleteFormNote', () => {
  it('off: nothing', async () => expect(await show('he')).toBe(''));
  it('on: one neutral line, in both languages', async () => {
    on = true;
    expect(await show('he')).toBe(he.profile.deleteFormNote);
    cleanup();
    const words = await show('en');
    expect(words).toBe(en.profile.deleteFormNote);
    expect(he.profile.deleteFormNote + words).not.toMatch(/21|נמצא|found/);
  });
});
