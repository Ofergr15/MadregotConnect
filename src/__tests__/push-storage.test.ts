// @vitest-environment happy-dom
import { readdirSync, readFileSync } from 'fs';
import path from 'path';
import { createElement } from 'react';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as pushStorage from '@/lib/push-storage';

/**
 * push-storage.ts exports one constant and no functions, so what can break is the
 * contract around it: PushOptIn writes the heal stamp under this key, recover.ts
 * clears it, and the module stays import-free because CrashScreen depends on it.
 */

const ensurePushSubscription = vi.hoisted(() => vi.fn());

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('@/lib/pwa', () => ({
  ensurePushSubscription,
  subscribeToPush: vi.fn(),
  isStandalone: () => true,
  isIosDevice: () => false,
}));
vi.mock('@/lib/client-log', () => ({ logClient: vi.fn() }));
vi.mock('@/components/onboarding/InstallStepProvider', () => ({ useInstallStep: () => ({ answered: true }) }));

const { PUSH_HEAL_DAY_KEY } = pushStorage;
const SRC = path.resolve(__dirname, '..');

describe('the module', () => {
  it('exports only the key, with the value already stored on phones', () => {
    // Renaming it orphans every existing stamp, so a change must be deliberate.
    expect(Object.entries(pushStorage)).toEqual([['PUSH_HEAL_DAY_KEY', 'push_sub_healed_on']]);  });

  it('has no imports, so the crash screen cannot be taken down through it', () => {
    const code = readFileSync(path.join(SRC, 'lib/push-storage.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/\bimport\b|\brequire\b|\bfrom\s*['"]/);
  });

  it('is the only source file that spells the key out', () => {
    const offenders = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.tsx?$/.test(f) && !f.startsWith('__tests__'))
      .filter((f) => readFileSync(path.join(SRC, f), 'utf8').includes(PUSH_HEAL_DAY_KEY));
    expect(offenders).toEqual([path.join('lib', 'push-storage.ts')]);
  });
});

describe('the heal stamp, from PushOptIn to hardReload', () => {
  const stamp = () => localStorage.getItem(PUSH_HEAL_DAY_KEY);

  /** A fresh page load: PushOptIn heals at most once per module life. */
  async function openApp() {
    cleanup();
    vi.resetModules();
    const { PushOptIn } = await import('@/components/PushOptIn');
    render(createElement(PushOptIn));
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-04T10:00:00Z') });
    localStorage.clear();
    localStorage.setItem('athlete_id', 'athlete-1');
    ensurePushSubscription.mockReset().mockResolvedValue({ ok: true, action: 'refreshed' });
    vi.stubGlobal('Notification', { permission: 'granted' });
    vi.stubGlobal('PushManager', class {});
    vi.stubGlobal('caches', undefined);
    vi.stubGlobal('navigator', { serviceWorker: { getRegistrations: async () => [] } });
    vi.spyOn(window.location, 'replace').mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('is written under the key, with the day and the account', async () => {
    await openApp();
    await waitFor(() => expect(stamp()).toBe('2026-03-04|athlete-1'));
    expect(ensurePushSubscription).toHaveBeenCalledWith('athlete-1');
  });

  it('is not written when the heal fails, so the next open retries', async () => {
    const failed = Promise.resolve({ ok: false, action: 'refreshed', error: 'save_failed_500' });
    ensurePushSubscription.mockReturnValue(failed);
    await openApp();
    expect(ensurePushSubscription).toHaveBeenCalledTimes(1);
    await failed;
    expect(stamp()).toBeNull();

    await openApp();
    expect(ensurePushSubscription).toHaveBeenCalledTimes(2);
  });

  it("skips the heal on today's stamp for this account", async () => {
    localStorage.setItem(PUSH_HEAL_DAY_KEY, '2026-03-04|athlete-1');
    await openApp();
    expect(ensurePushSubscription).not.toHaveBeenCalled();
  });

  it.each([
    ['yesterday', '2026-03-03|athlete-1'],
    ['another account', '2026-03-04|athlete-2'],
    ['the older day-only format', '2026-03-04'],
  ])('heals again on a stamp from %s', async (_label, old) => {
    localStorage.setItem(PUSH_HEAL_DAY_KEY, old);
    await openApp();
    await waitFor(() => expect(stamp()).toBe('2026-03-04|athlete-1'));
  });

  it('is cleared by hardReload, alone, and the next open heals the same day', async () => {
    await openApp();
    await waitFor(() => expect(stamp()).not.toBeNull());

    const { hardReload } = await import('@/lib/recover');
    await hardReload();
    expect(stamp()).toBeNull();
    expect(localStorage.getItem('athlete_id')).toBe('athlete-1');

    await openApp();
    await waitFor(() => expect(stamp()).toBe('2026-03-04|athlete-1'));
    expect(ensurePushSubscription).toHaveBeenCalledTimes(2);
  });
});
