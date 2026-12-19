// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Sentry WEB-E / WEB-J, on /feed: an error with the bare message "ec".
 *
 * The feed's birthday circles warm each honoree's year story with SWR `preload`
 * (components/feed/CelebrationStories). `preload` returns the request's promise and
 * the caller dropped it, so when that GET failed (a 500, a timeout, a dropped
 * connection, no session yet) nothing held a handler: the page got an unhandled
 * rejection, which Sentry's global handler files with whatever value the rejection
 * carried. Pinned here:
 *  - preloadApi() leaves no unhandled rejection when the request fails;
 *  - the promise SWR keeps for the key still rejects, so a screen that reads it
 *    later sees the failure as before;
 *  - a rejection that isn't an Error comes out of the fetcher as a real Error that
 *    names the request, not as a bare value.
 */

const fetchMock = vi.fn();
const bearerHeaders = vi.fn();

vi.mock('@sentry/nextjs', () => ({ captureMessage: vi.fn(), captureException: vi.fn() }));
vi.mock('@/lib/auth/bearer-headers', () => ({
  bearerHeaders: () => bearerHeaders(),
  invalidateBearerToken: () => {},
}));
vi.mock('@/lib/auth/silent-reauth', () => ({ trySilentReauth: async () => null }));
vi.mock('@/lib/supabase/client', () => ({
  getSupabase: () => ({
    auth: {
      signOut: async () => {},
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
  }),
}));

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
// Two macrotask turns: long enough for Node to have decided a rejection is unhandled.
const settle = () => new Promise((r) => setTimeout(r, 0)).then(() => new Promise((r) => setTimeout(r, 0)));

async function load() {
  vi.resetModules();
  return import('@/lib/api');
}

beforeEach(() => {
  fetchMock.mockReset();
  bearerHeaders.mockReset();
  bearerHeaders.mockResolvedValue({ Authorization: 'Bearer t' });
  unhandled.length = 0;
  process.on('unhandledRejection', onUnhandled);
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  process.off('unhandledRejection', onUnhandled);
  vi.unstubAllGlobals();
});

describe('preloadApi (the feed birthday warm-up)', () => {
  it('a failed warm-up is not an unhandled rejection', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    const { preloadApi } = await load();
    preloadApi('/api/birthday-year?athleteId=a1');
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(unhandled).toEqual([]);
  });

  it('a dropped connection during the warm-up is not one either', async () => {
    fetchMock.mockRejectedValue(new TypeError('Load failed'));
    const { preloadApi } = await load();
    preloadApi('/api/birthday-year?athleteId=a2');
    await settle();
    expect(unhandled).toEqual([]);
  });

  it('the bare SWR preload it replaces hands back a rejecting promise the caller dropped (the WEB-E / WEB-J shape)', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    const { apiFetcher } = await load();
    const { preload } = await import('swr');
    // Awaited here so the run stays clean; CelebrationStories used to discard it.
    const dropped = preload('/api/birthday-year?athleteId=a3', apiFetcher) as Promise<unknown>;
    await expect(dropped).rejects.toThrow('Request failed: 500');
  });

  it('the promise SWR keeps still rejects for a screen that reads the key later', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503, json: async () => ({}) });
    const { preloadApi, apiFetcher } = await load();
    const { preload } = await import('swr');
    preloadApi('/api/birthday-year?athleteId=a4');
    // A second preload of the same key hands back the stored request.
    const kept = preload('/api/birthday-year?athleteId=a4', apiFetcher) as Promise<unknown>;
    await expect(kept).rejects.toThrow('Request failed: 503');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('a rejection that is not an Error', () => {
  it('reaches the caller as a real Error naming the request', async () => {
    // auth-js / a polyfill rejecting with a bare value: what Sentry showed as "ec".
    bearerHeaders.mockRejectedValue('ec');
    const { apiFetcher } = await load();
    const err = await apiFetcher('/api/birthday-year?athleteId=a5').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('GET /api/birthday-year failed: ec');
    expect((err as Error).cause).toBe('ec');
  });

  it('a plain-object rejection is described, not "[object Object]"', async () => {
    bearerHeaders.mockRejectedValue({ code: 'ec' });
    const { apiFetcher } = await load();
    const err = await apiFetcher('/api/feed/celebrations').catch((e: unknown) => e);
    expect((err as Error).message).toBe('GET /api/feed/celebrations failed: {"code":"ec"}');
  });

  it('a real Error passes through untouched (timeouts keep their name)', async () => {
    const boom = Object.assign(new Error('signal timed out'), { name: 'TimeoutError' });
    fetchMock.mockRejectedValue(boom);
    const { apiFetcher } = await load();
    const err = await apiFetcher('/api/feed/pinned').catch((e: unknown) => e);
    expect(err).toBe(boom);
  });

  it('the asRequestError helper never throws on an odd value', async () => {
    const { asRequestError } = await load();
    const circular: Record<string, unknown> = {}; circular.self = circular;
    expect(asRequestError(circular, '/api/x?y=1').message).toBe('GET /api/x failed: [object Object]');
    expect(asRequestError(undefined, '/api/x').message).toBe('GET /api/x failed: undefined');
    expect(asRequestError('', '/api/x').message).toBe('GET /api/x failed: no reason given');
  });
});
