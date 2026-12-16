import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The entry queue opened from a "new member waiting" push showed
 * "לא הצלחנו לטעון את תור הכניסה" and healed by itself seconds later, and nothing
 * reached Sentry (owner, 2026-12-15). Pinned here:
 *  - a first request with no token waits for the session restore, then sends;
 *  - a 401 sent with no credential is retried once the session resolves;
 *  - client failures go to Sentry by path + status only, rate-limited per path;
 *  - a patient screen keeps its skeleton until retries are exhausted AND the grace is over;
 *  - server catch blocks report with route/status tags.
 */

const fetchMock = vi.fn();
const bearerHeaders = vi.fn();
const captureMessage = vi.fn();
const captureException = vi.fn();
let authListener: ((event: string, session: { access_token?: string } | null) => void) | null = null;

vi.mock('@sentry/nextjs', () => ({
  captureMessage: (...a: unknown[]) => captureMessage(...a),
  captureException: (...a: unknown[]) => captureException(...a),
}));
vi.mock('@/lib/auth/bearer-headers', () => ({
  bearerHeaders: () => bearerHeaders(),
  invalidateBearerToken: () => {},
}));
vi.mock('@/lib/auth/silent-reauth', () => ({ trySilentReauth: async () => null }));
vi.mock('@/lib/supabase/client', () => ({
  getSupabase: () => ({
    auth: {
      signOut: async () => {},
      onAuthStateChange: (cb: typeof authListener) => {
        authListener = cb;
        return { data: { subscription: { unsubscribe: () => { authListener = null; } } } };
      },
    },
  }),
}));

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const status = (s: number) => ({ ok: false, status: s, json: async () => ({}) });

async function load() {
  vi.resetModules();
  return import('@/lib/api');
}

describe('fetchJson waits for the session on a cold open', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    bearerHeaders.mockReset();
    captureMessage.mockReset();
    authListener = null;
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('holds the first tokenless request until the session restores, then sends it with the token', async () => {
    bearerHeaders
      .mockResolvedValueOnce({})
      .mockResolvedValue({ Authorization: 'Bearer restored' });
    fetchMock.mockResolvedValue(ok({ members: [] }));
    const { apiFetcher } = await load();

    const p = apiFetcher('/api/admin/entry-queue');
    await vi.waitFor(() => expect(authListener).not.toBeNull());
    expect(fetchMock).not.toHaveBeenCalled();
    authListener!('SIGNED_IN', { access_token: 'restored' });

    await expect(p).resolves.toEqual({ members: [] });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer restored');
  });

  it('gives up waiting after the bound and sends anyway', async () => {
    vi.useFakeTimers();
    bearerHeaders.mockResolvedValue({});
    fetchMock.mockResolvedValue(ok({ open: true }));
    const { apiFetcher, SESSION_RESTORE_WAIT_MS } = await load();

    const p = apiFetcher('/api/public/thing');
    await vi.advanceTimersByTimeAsync(SESSION_RESTORE_WAIT_MS);
    await expect(p).resolves.toEqual({ open: true });
  });

  it('retries a credential-less 401 once the session has a token, and does not report it', async () => {
    // Header lookups: first (no token, waits — resolves on INITIAL_SESSION with none),
    // second after the wait (still none), third after the 401 (now restored).
    bearerHeaders
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({})
      .mockResolvedValue({ Authorization: 'Bearer late' });
    fetchMock.mockResolvedValueOnce(status(401)).mockResolvedValueOnce(ok({ ok: 1 }));
    const { apiFetcher } = await load();

    const p = apiFetcher('/api/admin/entry-queue');
    await vi.waitFor(() => expect(authListener).not.toBeNull());
    authListener!('INITIAL_SESSION', null);

    await expect(p).resolves.toEqual({ ok: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe('Bearer late');
    expect(captureMessage).not.toHaveBeenCalled();
  });

  it('reports a 5xx with path and status only — no query string', async () => {
    bearerHeaders.mockResolvedValue({ Authorization: 'Bearer t' });
    fetchMock.mockResolvedValue(status(500));
    const { apiFetcher } = await load();

    await expect(apiFetcher('/api/admin/entry-queue?email=a@b.c')).rejects.toThrow('500');
    expect(captureMessage).toHaveBeenCalledTimes(1);
    const [msg, ctx] = captureMessage.mock.calls[0];
    expect(msg).toBe('API 500 /api/admin/entry-queue');
    expect(JSON.stringify(ctx)).not.toContain('a@b.c');
    expect(JSON.stringify(ctx)).not.toContain('Bearer');
    expect(ctx.tags).toMatchObject({ path: '/api/admin/entry-queue', status: '500' });
  });

  it('reports a timeout', async () => {
    bearerHeaders.mockResolvedValue({ Authorization: 'Bearer t' });
    fetchMock.mockRejectedValue(Object.assign(new Error('timed out'), { name: 'TimeoutError' }));
    const { apiFetcher } = await load();
    await expect(apiFetcher('/api/coach/roster')).rejects.toThrow();
    expect(captureMessage.mock.calls[0][0]).toBe('API timeout /api/coach/roster');
  });
});

describe('reportClientFetchError rate limit', () => {
  it('sends once per path per window', async () => {
    captureMessage.mockReset();
    const m = await import('@/lib/sentry/report-client-fetch');
    m.resetClientFetchReports();
    expect(m.reportClientFetchError('/api/x?a=1', 500, 1_000)).toBe(true);
    expect(m.reportClientFetchError('/api/x?a=2', 502, 2_000)).toBe(false);
    expect(m.reportClientFetchError('/api/y', 500, 2_000)).toBe(true);
    expect(m.reportClientFetchError('/api/x', 500, 1_000 + m.CLIENT_REPORT_WINDOW_MS)).toBe(true);
    expect(captureMessage).toHaveBeenCalledTimes(3);
  });
});

describe('holdFirstLoadError', () => {
  it('keeps the skeleton until retries are exhausted and the grace is over', async () => {
    const { holdFirstLoadError } = await load();
    const base = { hasData: false, hasError: true, retriesExhausted: false, graceOver: false };
    expect(holdFirstLoadError(base)).toBe(true);
    expect(holdFirstLoadError({ ...base, retriesExhausted: true })).toBe(true);
    expect(holdFirstLoadError({ ...base, graceOver: true })).toBe(true);
    expect(holdFirstLoadError({ ...base, retriesExhausted: true, graceOver: true })).toBe(false);
    expect(holdFirstLoadError({ ...base, hasData: true })).toBe(false);
    expect(holdFirstLoadError({ ...base, hasError: false })).toBe(false);
  });
});

describe('reportRouteError', () => {
  it('captures with route and status tags', async () => {
    captureException.mockReset();
    const { reportRouteError } = await import('@/lib/sentry/report-route-error');
    reportRouteError('admin/entry-queue', new Error('db down'));
    expect(captureException).toHaveBeenCalledTimes(1);
    const [err, ctx] = captureException.mock.calls[0];
    expect((err as Error).message).toBe('db down');
    expect(ctx.tags).toEqual({ route: 'admin/entry-queue', status: '500' });
  });

  it('is wired into the catch of every staff route a push opens', async () => {
    const fs = await import('node:fs');
    for (const r of ['admin/entry-queue', 'admin/registrations', 'admin/needs-you', 'coach/roster', 'public/signup/status']) {
      const src = fs.readFileSync(`src/app/api/${r}/route.ts`, 'utf8');
      expect(src, r).toContain(`reportRouteError('${r}'`);
    }
  });
});

describe('entry-queue page', () => {
  it('opts into the patient first load', async () => {
    const fs = await import('node:fs');
    const src = fs.readFileSync('src/app/(app)/dashboard/entry-queue/page.tsx', 'utf8');
    expect(src).toMatch(/useApi<QueueResponse>\('\/api\/admin\/entry-queue', undefined, \{ patientFirstLoad: true \}\)/);
  });
});
