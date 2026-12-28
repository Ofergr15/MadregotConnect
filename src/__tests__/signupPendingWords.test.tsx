// @vitest-environment happy-dom
// The two lines for whoever waits on the website, behind `signup_pending_words` (off).
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { RegisterReceived } from '@/app/register/RegisterReceived';
import { FEATURES, isAdminOnlyFeature, PUBLIC_FEATURE_KEYS } from '@/lib/features/flags';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const show = async (features: Record<string, boolean> | 'fails' | 'refused', state: 'new' | 'pending' | 'member' = 'new', locale: 'he' | 'en' = 'he') => {
  vi.stubGlobal('fetch', vi.fn(async () => {
    if (features === 'fails') throw new TypeError('offline');
    return new Response(JSON.stringify({ features }), { status: features === 'refused' ? 500 : 200 });
  }));
  render(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem"><RegisterReceived state={state} email="dana@example.test" name="Dana" /></NextIntlClientProvider>);
  await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
  return screen.queryByTestId('signup-pending-words')?.textContent ?? null;
};
const CODE = he.onboarding.pendingCodeAfterApproval;
const NO_MAIL = he.onboarding.pendingNoMailIfDeclined;

it('off, for an admin only, and readable signed out', () => {
  expect(FEATURES.signup_pending_words.defaultEnabled).toBe(false);
  expect(isAdminOnlyFeature('signup_pending_words')).toBe(true);
  expect(PUBLIC_FEATURE_KEYS).toContain('signup_pending_words');
});

describe('the page after the form', () => {
  it.each<[string, Parameters<typeof show>[0]]>([
    ['off', { signup_pending_words: false, signup_rejection_mail: false }], ['no answer about it', {}], ['no network', 'fails'], ['a server error', 'refused'],
  ])('%s: as before', async (_name, features) => {
    expect(await show(features)).toBeNull();
  });

  it.each(['new', 'pending'] as const)('on, %s: both lines while no mail follows a "no"', async (state) => {
    expect(await show({ signup_pending_words: true, signup_rejection_mail: false }, state)).toBe(CODE + NO_MAIL);
  });

  it('a mail follows a "no", or it is not known: only the line about the code', async () => {
    expect(await show({ signup_pending_words: true, signup_rejection_mail: true })).toBe(CODE);
    cleanup();
    expect(await show({ signup_pending_words: true })).toBe(CODE);
  });

  it('somebody who has an account does not wait', async () => {
    expect(await show({ signup_pending_words: true, signup_rejection_mail: false }, 'member')).toBeNull();
  });

  it('in English', async () => {
    expect(await show({ signup_pending_words: true, signup_rejection_mail: false }, 'new', 'en')).toBe(en.onboarding.pendingCodeAfterApproval + en.onboarding.pendingNoMailIfDeclined);
  });
});

it('the signed-in waiting page has them too, until they are let in', () => {
  expect(readFileSync('src/app/pending-approval/page.tsx', 'utf8')).toContain('{!lettingIn && <SignupPendingWords />}');
});
