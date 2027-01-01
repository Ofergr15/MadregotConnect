import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

// The first step after the approval, on an iPhone: the app once it can be downloaded, the website on the home screen otherwise.
const LINK = 'https://testflight.apple.com/join/abc';
const now = vi.hoisted(() => ({ ios: true, link: null as string | null | undefined }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => '/feed' }));
vi.mock('@/lib/pwa', async (o) => ({ ...(await o<object>()), isIosDevice: () => now.ios }));
// As the real one: nothing for whoever does not want it.
vi.mock('@/lib/install/app-download', () => ({ useAppDownload: (wanted = true) => (wanted ? now.link : null) }));

const { FirstStep } = await import('@/components/setup/SetupGate');
const draw = (birthDate: string | null = null) => renderToStaticMarkup(
  <NextIntlClientProvider locale="he" messages={he}><FirstStep birthDate={birthDate} onSkip={() => {}} /></NextIntlClientProvider>);

beforeEach(() => { now.ios = true; now.link = LINK; });

describe('the first step after the approval', () => {
  it('an iPhone is sent to the app, with a way on in the browser', () => {
    const html = draw();
    expect(html).toContain(`href="${LINK}"`);
    expect(html).toContain(he.setupGate.app_step2);
    expect(html).toContain(he.setupGate.app_skip);
    expect(html).not.toContain('install-video');
  });
  it('no download link: the home screen guide, as before', () => {
    now.link = null;
    expect(draw()).toContain('install-video');
    expect(draw()).not.toContain('setup-iphone-app');
  });
  it('not known yet: neither, so the wrong one never flashes', () => {
    now.link = undefined;
    expect(draw()).not.toMatch(/install-video|setup-iphone-app/);
  });
  it('known to be under 21, or not an iPhone: the website', () => {
    expect(draw(`${new Date().getFullYear() - 18}-01-01`)).not.toContain('setup-iphone-app');
    expect(draw('1990-05-01')).toContain('setup-iphone-app');
    now.ios = false;
    expect(draw()).not.toContain('setup-iphone-app');
  });
});
