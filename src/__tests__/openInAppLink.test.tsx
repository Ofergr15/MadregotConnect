// @vitest-environment happy-dom
// n3 (22.12): the "open in the app" fallback on the mail-link pages (/open, /join/<token>), and its madregot:// link.
// Stubbed: `fetch` (GET /api/features/public), the iPhone / home-screen checks and the pathname. Nothing else.
import { describe, expect, it, vi, beforeEach } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

const env = { ios: true, standalone: false };
vi.mock('@/lib/pwa', () => ({ isIosDevice: () => env.ios, isStandalone: () => env.standalone }));
vi.mock('next/navigation', () => ({ usePathname: () => '/join/abcDEF12' }));
import { OpenInAppLink } from '@/components/install/OpenInAppLink';
import { nativeAppHref } from '@/lib/open-in-app';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const features = (on: boolean) => vi.fn(async () => new Response(JSON.stringify({ features: { open_in_app_link: on } }), { status: 200 }));

async function render(props: { path?: string } = {}) {
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(React.createElement(OpenInAppLink, props)); });
  await act(async () => { await Promise.resolve(); });
  return host;
}

beforeEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; env.ios = true; env.standalone = false; });

describe('nativeAppHref', () => {
  it('maps our paths onto the app scheme', () => {
    expect(nativeAppHref('/join/abcDEF12')).toBe('madregot://join/abcDEF12');
    expect(nativeAppHref('/dashboard/entry-queue?at=mine')).toBe('madregot://dashboard/entry-queue?at=mine');
  });
  it('never points anywhere but our own screens', () => {
    expect(nativeAppHref('//evil.example')).toBe('madregot://dashboard');
    expect(nativeAppHref('https://evil.example')).toBe('madregot://dashboard');
    expect(nativeAppHref(null)).toBe('madregot://dashboard');
  });
});

describe('OpenInAppLink', () => {
  it('flag on, iPhone browser: the button opens the same screen in the app', async () => {
    const f = features(true); vi.stubGlobal('fetch', f);
    const host = await render();
    expect(f).toHaveBeenCalledWith('/api/features/public');
    expect(host.querySelector('a')?.getAttribute('href')).toBe('madregot://join/abcDEF12');
  });
  it('an explicit path (the /open target) wins over the page path', async () => {
    vi.stubGlobal('fetch', features(true));
    const host = await render({ path: '/dashboard/entry-queue?at=mine' });
    expect(host.querySelector('a')?.getAttribute('href')).toBe('madregot://dashboard/entry-queue?at=mine');
  });
  it('flag off (the default): nothing', async () => {
    vi.stubGlobal('fetch', features(false));
    expect((await render()).querySelector('a')).toBeNull();
  });
  it('not an iPhone, or the home-screen app: nothing, and no request', async () => {
    const f = features(true); vi.stubGlobal('fetch', f);
    env.ios = false;
    expect((await render()).querySelector('a')).toBeNull();
    env.ios = true; env.standalone = true;
    expect((await render()).querySelector('a')).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });
  it('a failed flag read: nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect((await render()).querySelector('a')).toBeNull();
  });
});
