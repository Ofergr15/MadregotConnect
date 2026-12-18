// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

vi.mock('@/lib/onboarding/use-onboarding', () => ({
  ONBOARDING_KEY: '/api/onboarding',
  useOnboarding: () => ({ data: undefined }),
}));
vi.mock('@/lib/install/v2', () => ({ useOnboardingV2: () => false }));
vi.mock('@/lib/install/use-computer', () => ({ useIsComputer: () => false }));
vi.mock('@/lib/pwa', () => ({
  isIosDevice: () => false,
  isStandalone: () => false,
  subscribeToPush: async () => ({ ok: true }),
}));
vi.mock('@/lib/onboarding/first-run-order', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/onboarding/first-run-order')>()),
  readPushPermission: () => 'default',
}));
vi.mock('@/lib/onboarding/track', () => ({ trackOnb: () => {} }));
vi.mock('@/lib/client-log', () => ({ logClient: () => {} }));
vi.mock('@/components/install/IosPermissionPreview', () => ({ IosPermissionPreview: () => null }));

import { FirstRunFlow, type Stage } from '@/components/onboarding/FirstRunFlow';

/**
 * The first-run sequence (components/onboarding/FirstRunFlow) moved to next-intl under
 * `onboarding.firstRunFlow`. Hebrew renders exactly as the hardcoded copy did; English
 * carries no Hebrew at all.
 */

const HEBREW = /[֐-׿]/;
const STAGES: Stage[] = ['welcome', 'push', 'pushDone', 'pushBlocked'];

type Locale = 'he' | 'en';
async function mount(locale: Locale, stage: Stage) {
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <FirstRunFlow previewStage={stage} />
      </NextIntlClientProvider>,
    );
  });
  return document.body;
}

afterEach(() => { cleanup(); });

describe('FirstRunFlow i18n', () => {
  it('renders the original Hebrew copy on every screen', async () => {
    let body = await mount('he', 'welcome');
    expect(body.textContent).toContain('נועה, ברוכים הבאים');
    expect(body.textContent).toContain('עוד 2 דברים קטנים, ומתחילים לרוץ');
    expect(body.textContent).toContain('סיור של דקה');
    expect(body.textContent).toContain('יאללה, מתחילים');
    expect(body.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('ברוכים הבאים');
    cleanup();

    body = await mount('he', 'push');
    expect(body.textContent).toContain('שהמאמן יוכל לכתוב לכם');
    expect(body.textContent).toContain('הפעלת התראות');
    expect(body.textContent).toContain('אחר כך');
    expect(body.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('שלב 1 מתוך 2');
    cleanup();

    body = await mount('he', 'pushDone');
    expect(body.textContent).toContain('מעולה, ההתראות פעילות');
    expect(body.textContent).toContain('מחכים להתראה…');
    expect(body.textContent).toContain('לסיור קצר באפליקציה');
    cleanup();

    body = await mount('he', 'pushBlocked');
    expect(body.textContent).toContain('ההתראות כבויות בטלפון');
    expect(body.textContent).toContain('הגדרות ← מדרגות ← הודעות ← לאפשר הודעות');
  });

  it('renders English with the values filled in', async () => {
    let body = await mount('en', 'welcome');
    expect(body.textContent).toContain('Noa, welcome');
    expect(body.textContent).toContain('2 more small things, and then we run');
    cleanup();
    body = await mount('en', 'push');
    expect(body.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Step 1 of 2');
  });

  it.each(STAGES)('%s carries no Hebrew in English', async (stage) => {
    const body = await mount('en', stage);
    expect(HEBREW.test(body.textContent ?? '')).toBe(false);
    for (const el of body.querySelectorAll('[aria-label]')) {
      expect(HEBREW.test(el.getAttribute('aria-label') ?? '')).toBe(false);
    }
  });
});
