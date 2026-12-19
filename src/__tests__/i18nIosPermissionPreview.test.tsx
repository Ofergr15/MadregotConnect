// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { IosPermissionPreview } from '@/components/install/IosPermissionPreview';

/**
 * The drawn permission popup moved to next-intl under `install.permissionPreview`.
 * The popup follows the PHONE's language in either app locale; only the hint under
 * it follows the app.
 */

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36';

async function mount(locale: 'he' | 'en', userAgent: string, language: string) {
  vi.stubGlobal('navigator', { userAgent, language, languages: [language] });
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <IosPermissionPreview />
      </NextIntlClientProvider>,
    );
  });
  return { text: document.body.textContent ?? '', dir: document.querySelector('[dir]')?.getAttribute('dir') };
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const PHONES = [
  ['iPhone', IPHONE, 'en-US', 'ltr', '“Madregot” Would Like to Send You NotificationsNotifications may include alerts, sounds, and icon badges.Don’t AllowAllow', 'Allow'],
  ['iPhone', IPHONE, 'he-IL', 'rtl', '״מדרגות״ רוצה לשלוח לך הודעותההודעות עשויות לכלול התראות, צלילים וסמלים.אל תאפשראפשר', 'אפשר'],
  ['Android', ANDROID, 'en-US', 'ltr', 'Allow madregot.app to send notifications?Don’t allowAllow', 'Allow'],
  ['Android', ANDROID, 'he-IL', 'rtl', 'לאפשר ל-madregot.app לשלוח התראות?אין לאפשראישור', 'אישור'],
] as const;

describe('IosPermissionPreview i18n', () => {
  it.each(PHONES)('%s (%#): the popup stays in the phone language, the hint in the app language', async (_phone, ua, language, dir, popup, button) => {
    expect(await mount('he', ua, language)).toEqual({ text: `${popup}↑ בחלון שיופיע לוחצים ״${button}״`, dir });
    cleanup();
    expect(await mount('en', ua, language)).toEqual({ text: `${popup}↑ In the window that appears, tap “${button}”`, dir });
  });

  it('both message files carry the same popup texts', () => {
    const { hint: _he, ...popupsHe } = he.install.permissionPreview;
    const { hint: _en, ...popupsEn } = en.install.permissionPreview;
    expect(popupsEn).toEqual(popupsHe);
  });
});
