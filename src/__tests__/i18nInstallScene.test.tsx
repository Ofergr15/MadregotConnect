// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { InstallScene } from '@/components/install/InstallScene';
import type { InstallScene as Scene } from '@/lib/install/steps';

/**
 * The install guide's phone drawings (components/install/InstallScene) moved to next-intl
 * under `install.scene`. Hebrew renders exactly as the hardcoded copy did; English carries
 * no Hebrew at all.
 */

const HEBREW = /[֐-׿]/;
const SCENES: Scene[] = [
  'safari-share', 'safari26-menu', 'safari26-share', 'share-sheet', 'add-confirm',
  'home-icon', 'inapp-menu', 'android-dialog', 'android-menu',
];

type Locale = 'he' | 'en';
async function mount(locale: Locale, scene: Scene, browser: 'Safari' | 'Chrome' = 'Safari') {
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <InstallScene scene={scene} browser={browser} />
      </NextIntlClientProvider>,
    );
  });
  return document.body.textContent ?? '';
}

afterEach(() => { cleanup(); });

describe('InstallScene i18n', () => {
  it('renders the original Hebrew copy', async () => {
    expect(await mount('he', 'share-sheet')).toContain('הוספה למסך הבית');
    cleanup();
    expect(await mount('he', 'add-confirm')).toMatch(/ביטול.*הוספה למסך הבית.*הוספה.*מדרגות/);
    cleanup();
    expect(await mount('he', 'inapp-menu', 'Chrome')).toContain('פתיחה ב-Chrome');
    cleanup();
    const dialog = await mount('he', 'android-dialog');
    expect(dialog).toContain('להתקין את האפליקציה?');
    expect(dialog).toContain('התקנה');
    cleanup();
    expect(await mount('he', 'android-menu')).toContain('התקנת אפליקציה');
  });

  it('renders English with the browser name filled in', async () => {
    expect(await mount('en', 'inapp-menu', 'Safari')).toContain('Open in Safari');
    cleanup();
    expect(await mount('en', 'share-sheet')).toContain('Add to Home Screen');
  });

  it.each(SCENES)('%s carries no Hebrew in English', async (scene) => {
    expect(HEBREW.test(await mount('en', scene))).toBe(false);
  });
});
