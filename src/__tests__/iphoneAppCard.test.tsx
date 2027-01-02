// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

// The card inside the website that leads an iPhone to the app: who sees it, where, and what a tap opens.
const LINK = 'https://testflight.apple.com/join/abc';
const now = vi.hoisted(() => ({ ios: true, path: '/feed', link: null as string | null }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => now.path }));
vi.mock('@/lib/pwa', async (o) => ({ ...(await o<object>()), isIosDevice: () => now.ios }));
vi.mock('@/lib/api', async (o) => ({ ...(await o<object>()), apiHeaders: async () => ({}) }));
const { IphoneAppStrip } = await import('@/components/install/IphoneAppStrip');
const draw = () => render(<NextIntlClientProvider locale="he" timeZone="Asia/Jerusalem" messages={he}><IphoneAppStrip /></NextIntlClientProvider>);

beforeEach(() => {
  localStorage.clear();
  Object.assign(now, { ios: true, path: '/feed', link: LINK });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ link: now.link }) })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the iPhone app card', () => {
  it('a tap opens the written steps, and only there the download', async () => {
    const { findByText, getByTestId, container } = draw();
    const button = await findByText(he.install.iphoneAppGet);
    expect(container.innerHTML).not.toContain(LINK);
    fireEvent.click(button);
    expect(getByTestId('setup-iphone-app').getAttribute('href')).toBe(LINK);
    await findByText(he.setupGate.app_step2);
  });
  it('× and "in the browser" put it away', async () => {
    const first = draw();
    fireEvent.click(await first.findByLabelText(he.install.stripHide));
    expect(first.container.innerHTML).toBe('');
    cleanup();
    vi.mocked(fetch).mockClear();
    expect(draw().container.innerHTML).toBe('');
    expect(fetch).not.toHaveBeenCalled();
  });
  it('not on another screen, not off an iPhone: not even asked', async () => {
    now.path = '/dashboard/profile';
    draw();
    cleanup();
    Object.assign(now, { path: '/feed', ios: false });
    draw();
    await new Promise((r) => setTimeout(r, 10));
    expect(fetch).not.toHaveBeenCalled();
  });
  it('the server says no (has the app, under 21, no link): nothing', async () => {
    now.link = null;
    const { container } = draw();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 10));
    expect(container.innerHTML).toBe('');
  });
});
