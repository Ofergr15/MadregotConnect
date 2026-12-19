import { afterEach, describe, expect, it, vi } from 'vitest';
import { withNetworkRetry } from '@/lib/sw-page-retry';

/**
 * The wrapper's contract with its surroundings: the real `fetch` default that
 * src/app/sw.ts relies on, and what it hands to / takes from the strategy.
 * When to retry and when not to is covered in swPageRetry.test.ts.
 */

const req = (path = '/feed', init?: RequestInit) =>
  new Request(`https://example.test${path}`, init);

const failing = () => ({
  handle: async (): Promise<Response> => {
    throw new Error('no-response');
  },
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('withNetworkRetry: the default fetch', () => {
  it('re-issues the request through the global fetch, with no extra arguments', async () => {
    const live = new Response('live');
    const fetchMock = vi.fn(async () => live);
    vi.stubGlobal('fetch', fetchMock);
    const request = req();

    expect(await withNetworkRetry(failing()).handle({ request })).toBe(live);
    // One argument only: an init here could add the very timeout the retry avoids.
    expect(fetchMock.mock.calls).toEqual([[request]]);
  });

  it('looks fetch up when it retries, not when it is wrapped', async () => {
    const early = vi.fn(async () => new Response('early'));
    const late = vi.fn(async () => new Response('late'));
    vi.stubGlobal('fetch', early);
    const wrapped = withNetworkRetry(failing());
    vi.stubGlobal('fetch', late);

    expect(await (await wrapped.handle({ request: req() })).text()).toBe('late');
    expect(early).not.toHaveBeenCalled();
  });

  it('leaves the global fetch alone when the strategy answers', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const stored = new Response('stored');

    const wrapped = withNetworkRetry({ handle: async () => stored });
    expect(await wrapped.handle({ request: req() })).toBe(stored);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects with the network error, not the strategy error', async () => {
    const offline = new TypeError('Failed to fetch');
    vi.stubGlobal('fetch', vi.fn(async () => { throw offline; }));

    await expect(withNetworkRetry(failing()).handle({ request: req() })).rejects.toBe(offline);
  });
});

describe('withNetworkRetry: the wrapped strategy', () => {
  it('does nothing until a request arrives', () => {
    const handle = vi.fn();
    const doFetch = vi.fn();
    withNetworkRetry({ handle }, doFetch);
    expect(handle).not.toHaveBeenCalled();
    expect(doFetch).not.toHaveBeenCalled();
  });

  it('hands over the same params object, extra fields included', async () => {
    const handle = vi.fn(async (_params: { request: Request; event: string }) => new Response('ok'));
    const params = { request: req(), event: 'fetch-event' };

    await withNetworkRetry({ handle }, vi.fn()).handle(params);
    expect(handle).toHaveBeenCalledTimes(1);
    expect(handle.mock.calls[0][0]).toBe(params);
  });

  // Serwist strategies are class instances whose handle() reads `this`. Losing the
  // binding would throw on every request and silently turn each one into a retry.
  it('keeps `this` on a class-based strategy', async () => {
    class Strategy {
      constructor(private readonly body: string) {}
      async handle(_params: { request: Request }) {
        return new Response(this.body);
      }
    }
    const doFetch = vi.fn();
    const res = await withNetworkRetry(new Strategy('from instance'), doFetch).handle({ request: req() });
    expect(await res.text()).toBe('from instance');
    expect(doFetch).not.toHaveBeenCalled();
  });

  it('retries a strategy that throws synchronously', async () => {
    const doFetch = vi.fn(async () => new Response('live'));
    const wrapped = withNetworkRetry(
      { handle: (): Promise<Response> => { throw new Error('sync'); } },
      doFetch,
    );
    expect(await (await wrapped.handle({ request: req() })).text()).toBe('live');
    expect(doFetch).toHaveBeenCalledTimes(1);
  });

  it('passes a redirect through without retrying', async () => {
    const redirect = new Response(null, { status: 307, headers: { location: '/login' } });
    const doFetch = vi.fn();
    const wrapped = withNetworkRetry({ handle: async () => redirect }, doFetch);
    expect(await wrapped.handle({ request: req() })).toBe(redirect);
    expect(doFetch).not.toHaveBeenCalled();
  });
});

describe('withNetworkRetry: the retry answer', () => {
  it('returns an error page from the retry as is, without a third request', async () => {
    const unavailable = new Response('down', { status: 503 });
    const doFetch = vi.fn(async () => unavailable);
    expect(await withNetworkRetry(failing(), doFetch).handle({ request: req() })).toBe(unavailable);
    expect(doFetch).toHaveBeenCalledTimes(1);
  });

  it('keeps concurrent requests apart: only the failed one is retried', async () => {
    const doFetch = vi.fn(async (r: Request) => new Response(`live ${new URL(r.url).pathname}`));
    const wrapped = withNetworkRetry(
      {
        handle: async ({ request }: { request: Request }) => {
          const { pathname } = new URL(request.url);
          if (pathname === '/cold') throw new Error('no-response');
          return new Response(`stored ${pathname}`);
        },
      },
      doFetch,
    );
    const answers = await Promise.all(
      ['/warm', '/cold'].map(async (p) => (await wrapped.handle({ request: req(p) })).text()),
    );
    expect(answers).toEqual(['stored /warm', 'live /cold']);
    expect(doFetch).toHaveBeenCalledTimes(1);
  });

  it('goes back to the strategy on the next request after a retry', async () => {
    const handle = vi
      .fn<(params: { request: Request }) => Promise<Response>>()
      .mockRejectedValueOnce(new Error('no-response'))
      .mockResolvedValueOnce(new Response('stored'));
    const doFetch = vi.fn(async () => new Response('live'));
    const wrapped = withNetworkRetry({ handle }, doFetch);

    expect(await (await wrapped.handle({ request: req() })).text()).toBe('live');
    expect(await (await wrapped.handle({ request: req() })).text()).toBe('stored');
    expect(doFetch).toHaveBeenCalledTimes(1);
  });
});
