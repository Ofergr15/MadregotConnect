// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { IosPermissionPreview } from '@/components/install/IosPermissionPreview';

/**
 * components/install/IosPermissionPreview moved to next-intl under `iosPermissionPreview`.
 * The drawn popup follows the PHONE's language, never the app's: the same text in either
 * locale, exactly what the hardcoded copy said. Only the hint line follows the app.
 */

const IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0';

type Locale = 'he' | 'en';
async function mount(locale: Locale, ua: string, lang: string) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua);
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue([lang]);
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <IosPermissionPreview />
      </NextIntlClientProvider>,
    );
  });
}
const text = () => document.body.textContent ?? '';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const POPUPS = [
  { ua: IOS, lang: 'he-IL', dir: 'rtl', parts: ['״מדרגות״ רוצה לשלוח לך הודעות', 'ההודעות עשויות לכלול התראות, צלילים וסמלים.', 'אל תאפשר', 'אפשר'], yes: 'אפשר' },
  { ua: IOS, lang: 'en-US', dir: 'ltr', parts: ['“Madregot” Would Like to Send You Notifications', 'Notifications may include alerts, sounds, and icon badges.', 'Don’t Allow', 'Allow'], yes: 'Allow' },
  { ua: ANDROID, lang: 'he-IL', dir: 'rtl', parts: ['לאפשר ל-madregot.app לשלוח התראות?', 'אין לאפשר', 'אישור'], yes: 'אישור' },
  { ua: ANDROID, lang: 'en-US', dir: 'ltr', parts: ['Allow madregot.app to send notifications?', 'Don’t allow', 'Allow'], yes: 'Allow' },
] as const;

describe('IosPermissionPreview', () => {
  for (const p of POPUPS) {
    for (const locale of ['he', 'en'] as const) {
      it(`draws the ${p.ua === IOS ? 'iOS' : 'Android'} ${p.lang} popup verbatim in the ${locale} app`, async () => {
        await mount(locale, p.ua, p.lang);
        for (const part of p.parts) expect(text()).toContain(part);
        expect(document.querySelector('[dir]')?.getAttribute('dir')).toBe(p.dir);
        const hint = locale === 'he' ? `↑ בחלון שיופיע לוחצים ״${p.yes}״` : `↑ In the window that appears, tap “${p.yes}”`;
        expect(text()).toContain(hint);
      });
    }
  }

  it('the Android popup has no body line', async () => {
    await mount('en', ANDROID, 'en-US');
    expect(text()).not.toContain('Notifications may include');
  });
});
