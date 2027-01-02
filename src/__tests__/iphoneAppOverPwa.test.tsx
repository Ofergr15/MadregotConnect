import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

// The first step after the approval, on an iPhone: the app once it can be downloaded, the website on the home screen otherwise.
const LINK = 'https://testflight.apple.com/join/abc';
const now = vi.hoisted(() => ({ ios: true, link: null as string | null | undefined }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => '/feed' }));
vi.mock('@/lib/pwa', async (o) => ({ ...(await o<object>()), isIosDevice: () => now.ios }));
// As the real one: nothing for whoever does not want it.
vi.mock('@/lib/install/app-download', () => ({ useAppDownload: (wanted = true) => (wanted ? now.link : null) }));

const { FirstStep, androidSteps } = await import('@/components/setup/SetupGate');
const draw = (birthDate: string | null = null, under21 = false) => renderToStaticMarkup(
  <NextIntlClientProvider locale="he" messages={he}><FirstStep birthDate={birthDate} under21={under21} onSkip={() => {}} /></NextIntlClientProvider>);

beforeEach(() => { now.ios = true; now.link = LINK; });

describe('the first step after the approval', () => {
  it('an iPhone is sent to the app, with a way on in the browser', () => {
    const html = draw();
    expect(html).toContain(`href="${LINK}"`);
    expect(html).toContain(he.setupGate.app_step2);
    expect(html).toContain(he.setupGate.app_skip);
    expect(html).not.toContain('install-iphone-steps');
  });
  it('no download link: the home screen guide, as before', () => {
    now.link = null;
    expect(draw()).toContain('install-iphone-steps');
    expect(draw()).not.toContain('setup-iphone-app');
  });
  it('not known yet: neither, so the wrong one never flashes', () => {
    now.link = undefined;
    expect(draw()).not.toMatch(/install-iphone-steps|setup-iphone-app/);
  });
  it('known to be under 21, or not an iPhone: the website', () => {
    expect(draw(`${new Date().getFullYear() - 18}-01-01`)).not.toContain('setup-iphone-app');
    expect(draw(null, true)).not.toContain('setup-iphone-app');
    expect(draw('1990-05-01')).toContain('setup-iphone-app');
    now.ios = false;
    expect(draw()).not.toContain('setup-iphone-app');
  });
});

describe('Android with no install window', () => {
  const UA = 'Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile';
  it('the steps are written out, by browser, in both languages', () => {
    expect(androidSteps('android', UA)).toEqual(['android_menu', 'android_add', 'android_open']);
    expect(androidSteps('android', `${UA} SamsungBrowser/28`)?.[0]).toBe('android_menuSamsung');
    expect(androidSteps('android-inapp', UA)?.[0]).toBe('android_toChrome');
    expect(androidSteps('ios-safari', UA)).toBeNull();
    for (const k of ['android_menu', 'android_menuSamsung', 'android_add', 'android_open', 'android_toChrome', 'install_subNoVideo'] as const) {
      expect(he.setupGate[k]).toBeTruthy();
      expect(en.setupGate[k]).toBeTruthy();
    }
  });
  it('no video is promised where none is shown', () => {
    expect(he.setupGate.install_subNoVideo).not.toContain('סרטון');
  });
});
