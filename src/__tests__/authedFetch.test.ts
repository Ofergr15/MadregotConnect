import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getSession = vi.fn();
vi.mock('@/lib/supabase/client', () => ({
  getSupabase: () => ({ auth: { getSession } }),
}));

import { authedFetch } from '@/lib/auth/authed-fetch';

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response('ok'));
  getSession.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('authedFetch', () => {
  it('adds the bearer token and keeps the caller headers and other init fields', async () => {
    getSession.mockResolvedValue({ data: { session: { access_token: 'tok-123' } } });
    await authedFetch('/api/photos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/photos');
    expect(init.method).toBe('POST');
    expect(init.body).toBe('{}');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer tok-123' });
  });

  it('sends no Authorization header when there is no session', async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    await authedFetch('/api/photos');
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers).toEqual({});
  });

  it('lets the session token win over a caller-supplied Authorization header', async () => {
    getSession.mockResolvedValue({ data: { session: { access_token: 'real' } } });
    await authedFetch('/api/photos', { headers: { Authorization: 'Bearer stale' } });
    const [, init] = fetchMock.mock.calls[0];
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer real');
  });

  it('returns the fetch response untouched', async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    const res = await authedFetch('/x');
    expect(await res.text()).toBe('ok');
  });
});
