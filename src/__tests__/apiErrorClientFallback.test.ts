import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errorCodeOfResponse } from '@/lib/api-error';

/**
 * Task 232: the client side of the error-code catalogue (docs/api-errors.md).
 *
 * A screen switches on `code`, never on the wording of `error`. Most routes send one
 * now, but not all, and a failure can arrive with no JSON at all (a proxy 502 page, an
 * aborted body). Whatever arrives, the client must still get a stable code — the
 * body's own when it is a slug, the generic one for the status otherwise.
 */

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('errorCodeOfResponse — the fallback a client reads', () => {
  it('keeps a catalogue code and a route\'s own code', async () => {
    expect(await errorCodeOfResponse(json(403, { error: 'pending', code: 'pending' }))).toBe('pending');
    expect(await errorCodeOfResponse(json(401, { error: 'wrong-code', code: 'wrong-code', left: 2 }))).toBe('wrong-code');
    expect(await errorCodeOfResponse(json(503, { error: 'not_set_up', code: 'migration_pending' }))).toBe('migration_pending');
  });

  it('missing code → the generic code for the status', async () => {
    expect(await errorCodeOfResponse(json(404, { error: 'Feed item not found' }))).toBe('not_found');
    expect(await errorCodeOfResponse(json(409, { error: 'This run is cancelled' }))).toBe('conflict');
    expect(await errorCodeOfResponse(json(500, { error: 'Failed' }))).toBe('internal');
  });

  it('a code that is not a slug (a leaked DB code) is ignored, not passed on', async () => {
    expect(await errorCodeOfResponse(json(500, { error: 'x', code: 'PGRST205' }))).toBe('internal');
    expect(await errorCodeOfResponse(json(400, { error: 'x', code: 42 }))).toBe('bad_request');
  });

  it('no JSON body at all (proxy error page, empty body) → the status decides', async () => {
    expect(await errorCodeOfResponse(new Response('<html>Bad gateway</html>', { status: 502 }))).toBe('unavailable');
    expect(await errorCodeOfResponse(new Response(null, { status: 429 }))).toBe('rate_limited');
    expect(await errorCodeOfResponse(json(401, null))).toBe('unauthenticated');
  });

  it('reads a clone, so the caller can still read the body', async () => {
    const res = json(404, { error: 'gone', code: 'not_found' });
    await errorCodeOfResponse(res);
    expect(await res.json()).toEqual({ error: 'gone', code: 'not_found' });
  });

  it('a plain mock without clone() (tests, polyfills) works too', async () => {
    expect(await errorCodeOfResponse({ status: 403, json: async () => ({ error: 'nope' }) })).toBe('forbidden');
    expect(await errorCodeOfResponse({ status: 500, json: async () => { throw new SyntaxError('bad json'); } })).toBe('internal');
    expect(await errorCodeOfResponse({ status: 404 })).toBe('not_found');
  });
});

// The SWR fetcher every useApi() screen goes through attaches the code to the error it throws.
const fetchMock = vi.fn();
vi.mock('@/lib/auth/bearer-headers', () => ({
  bearerHeaders: async () => ({}),
  invalidateBearerToken: () => {},
}));
vi.mock('@/lib/auth/silent-reauth', () => ({ trySilentReauth: async () => null }));
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ auth: { signOut: async () => {} } }) }));

describe('apiFetcher — the thrown error carries a stable code', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  async function failWith(res: Response) {
    fetchMock.mockResolvedValueOnce(res);
    vi.resetModules();
    const { apiFetcher } = await import('@/lib/api');
    return apiFetcher('/api/feed').then(() => { throw new Error('expected a rejection'); }, (e: Error & { status?: number; code?: string }) => e);
  }

  it('the route\'s own code', async () => {
    const e = await failWith(json(503, { error: 'not-ready', code: 'unavailable' }));
    expect(e.status).toBe(503);
    expect(e.code).toBe('unavailable');
  });

  it('an unconverted route (no code) → the generic code for the status', async () => {
    const e = await failWith(json(404, { error: 'Activity not found' }));
    expect(e).toMatchObject({ status: 404, code: 'not_found' });
  });

  it('a non-JSON failure → still a code, and the message is unchanged', async () => {
    const e = await failWith(new Response('upstream down', { status: 504 }));
    expect(e).toMatchObject({ status: 504, code: 'unavailable', message: 'Request failed: 504' });
  });
});
