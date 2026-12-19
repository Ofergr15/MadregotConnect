import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { CrashScreen, HE_CRASH_COPY } from '@/components/CrashScreen';
import { LocalizedCrashScreen } from '@/components/LocalizedCrashScreen';

vi.mock('@/lib/recover', async (orig) => ({
  ...(await orig<typeof import('@/lib/recover')>()),
  hardReload: vi.fn(async () => {}),
}));

const crash = new Error('boom');
const stale = Object.assign(new Error('Loading chunk 12 failed'), { name: 'ChunkLoadError' });

const html = (locale: 'he' | 'en', node: React.ReactNode) => renderToStaticMarkup(
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>,
);

describe('CrashScreen copy', () => {
  it('the inline Hebrew fallback is exactly messages/he.json crashScreen', () => {
    expect(HE_CRASH_COPY).toEqual(he.crashScreen);
    expect(Object.keys(en.crashScreen).sort()).toEqual(Object.keys(he.crashScreen).sort());
  });

  it('with no provider (global-error) renders the Hebrew, right to left', () => {
    const out = renderToStaticMarkup(<CrashScreen error={crash} retry={() => {}} scope="global" />);
    expect(out).toContain('dir="rtl"');
    for (const s of [he.crashScreen.title, he.crashScreen.body, he.crashScreen.retry, he.crashScreen.reload, he.crashScreen.home]) {
      expect(out).toContain(s);
    }
  });

  it('inside the provider, Hebrew output is unchanged', () => {
    const a = renderToStaticMarkup(<CrashScreen error={crash} retry={() => {}} scope="app" />);
    const b = html('he', <LocalizedCrashScreen error={crash} retry={() => {}} scope="app" />);
    expect(b).toBe(a);
    const s1 = renderToStaticMarkup(<CrashScreen error={stale} scope="app" />);
    const s2 = html('he', <LocalizedCrashScreen error={stale} scope="app" />);
    expect(s2).toBe(s1);
    expect(s2).toContain(he.crashScreen.staleTitle);
    expect(s2).toContain(he.crashScreen.staleBody);
  });

  it('inside the provider, English renders English, left to right', () => {
    const out = html('en', <LocalizedCrashScreen error={crash} retry={() => {}} scope="app" />);
    expect(out).toContain('dir="ltr"');
    for (const s of ['Something got stuck', 'Try again', 'Reload', 'Back to home']) expect(out).toContain(s);
    expect(out).not.toMatch(/[֐-׿]/);
    const st = html('en', <LocalizedCrashScreen error={stale} scope="app" />);
    expect(st).toContain('Updating to the new version');
    expect(st).not.toMatch(/[֐-׿]/);
  });
});
