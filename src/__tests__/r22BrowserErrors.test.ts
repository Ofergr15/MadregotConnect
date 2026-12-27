// @isolate
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isStaleBundleError, reloadForStaleBundle, STALE_RELOAD_KEY, STALE_RELOAD_WINDOW_MS } from '@/lib/recover';
import { networkErrorResponse } from '@/lib/sw-network-error';
import { isNetworkDrop } from '@/components/ClientEventReporter';

/**
 * R22 G5, browser errors. Three causes fixed:
 *  - 156 chunk load failed: Turbopack's wording is a stale bundle, and the automatic
 *    reload has a loop guard.
 *  - 137 (147/126) FetchEvent no-response: the worker's NetworkOnly failure reads as an
 *    ordinary network drop.
 *  - 187 SW register: already fixed on 16.12 (swRegisterUnhandled.test.ts).
 */
describe('156: Turbopack chunk errors are stale bundles', () => {
  it('reads "Failed to load chunk ... from module" as stale', () => {
    expect(isStaleBundleError(new Error('Failed to load chunk /_next/static/chunks/0a1b2c.js from module 4321'))).toBe(true);
  });
  it('does not read an unrelated "failed to load" as stale', () => {
    expect(isStaleBundleError(new Error('Failed to load profile'))).toBe(false);
  });
});

describe('156: the automatic stale reload runs once a minute per tab', () => {
  const replace = vi.fn();
  let session: Record<string, string>;

  beforeEach(() => {
    replace.mockReset();
    session = {};
    vi.stubGlobal('window', { location: { href: 'https://example.test/feed', replace, reload: vi.fn() } });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => session[k] ?? null,
      setItem: (k: string, v: string) => { session[k] = v; },
      removeItem: (k: string) => { delete session[k]; },
    });
    vi.stubGlobal('caches', { keys: async () => [], delete: vi.fn() });
    vi.stubGlobal('navigator', { serviceWorker: { getRegistrations: async () => [] } });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reloads the first time and stamps the tab', async () => {
    await expect(reloadForStaleBundle(1_000_000)).resolves.toBe(true);
    expect(replace).toHaveBeenCalledTimes(1);
    expect(session[STALE_RELOAD_KEY]).toBe('1000000');
  });

  it('does not reload again inside the window (no reload loop)', async () => {
    session[STALE_RELOAD_KEY] = '1000000';
    await expect(reloadForStaleBundle(1_000_000 + STALE_RELOAD_WINDOW_MS - 1)).resolves.toBe(false);
    expect(replace).not.toHaveBeenCalled();
  });

  it('reloads again once the window has passed', async () => {
    session[STALE_RELOAD_KEY] = '1000000';
    await expect(reloadForStaleBundle(1_000_000 + STALE_RELOAD_WINDOW_MS)).resolves.toBe(true);
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it('still reloads once when sessionStorage throws', async () => {
    vi.stubGlobal('sessionStorage', { getItem: () => { throw new Error('SecurityError'); }, setItem: () => { throw new Error('x'); } });
    await expect(reloadForStaleBundle(5)).resolves.toBe(true);
    expect(replace).toHaveBeenCalledTimes(1);
  });
});

describe('137: a failed NetworkOnly answers with a plain network error', () => {
  const req = (init: { destination?: string; mode?: string }) => ({ destination: init.destination ?? '', mode: init.mode ?? 'cors' }) as unknown as Request;

  it('an API fetch gets Response.error() instead of a rejected respondWith', async () => {
    const res = await networkErrorResponse.handlerDidError({ request: req({}) });
    expect(res).toBeInstanceOf(Response);
    expect(res!.type).toBe('error');
  });

  it('a document navigation is left to the offline fallback', async () => {
    expect(await networkErrorResponse.handlerDidError({ request: req({ destination: 'document', mode: 'navigate' }) })).toBeUndefined();
    expect(await networkErrorResponse.handlerDidError({ request: req({ mode: 'navigate' }) })).toBeUndefined();
  });

  it('the reporter reads Safari\'s worker-wrapped drop as a network drop', () => {
    expect(isNetworkDrop('FetchEvent.respondWith received an error: no-response: no-response :: [{"url":"https://x.supabase.co/rest/v1/a"}]')).toBe(true);
    expect(isNetworkDrop('FetchEvent.respondWith received an error: TypeError: Load failed')).toBe(true);
    expect(isNetworkDrop('Cannot read properties of undefined')).toBe(false);
  });
});

describe('sw.ts wiring', () => {
  it('adds the network-error plugin to both NetworkOnly rules after Serwist is built', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../app/sw.ts', import.meta.url), 'utf8');
    const built = src.indexOf('const serwist = new Serwist(');
    expect(src.indexOf('apiNetworkOnly.plugins.push(networkErrorResponse)')).toBeGreaterThan(built);
    expect(src.indexOf('supabaseNetworkOnly.plugins.push(networkErrorResponse)')).toBeGreaterThan(built);
    expect(src).toMatch(/startsWith\('\/api\/'\),\s*handler: apiNetworkOnly/);
    expect(src).toMatch(/endsWith\('\.supabase\.co'\),\s*handler: supabaseNetworkOnly/);
  });
});
