import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

/** POST /api/auth/silent-session: a browser of a removed member gets no new session, and its cookie goes. */
const h = vi.hoisted(() => ({ status: 'active', minted: [] as string[] }));
vi.mock('@/lib/auth/device-token', async (orig) => ({ ...(await orig<typeof import('@/lib/auth/device-token')>()), readDeviceToken: () => 'm@x', signDeviceToken: () => 'signed' }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({}) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => {
  const q: any = { from: () => q, select: () => q, ilike: async () => ({ data: [{ id: 'm', name: 'M', email: 'm@x', role: 'runner', status: h.status, created_at: '2026-01-01' }], error: null }) };
  return q;
} }));
vi.mock('@/lib/auth/synthetic-session', () => ({ createSyntheticSession: async (_a: unknown, email: string) => { h.minted.push(email); return { session: { access_token: 'a' }, error: null }; } }));
const { POST } = await import('@/app/api/auth/silent-session/route');
const { DEVICE_COOKIE } = await import('@/lib/auth/device-token');
const call = () => POST(new NextRequest('https://app.example/api/auth/silent-session', { method: 'POST' }));

describe('silent-session', () => {
  beforeEach(() => { h.minted.length = 0; });

  it('removed: 401 like a browser we do not know, no session, cookie deleted', async () => {
    h.status = 'removed';
    const res = await call();
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'no_device_token' });
    expect(h.minted).toEqual([]);
    expect(res.cookies.get(DEVICE_COOKIE)?.value).toBe('');
  });

  it.each(['active', 'invited', 'paused', 'disconnected'])('%s: a new session as before', async (status) => {
    h.status = status;
    const res = await call();
    expect(res.status).toBe(200);
    expect(h.minted).toEqual(['m@x']);
    expect(res.cookies.get(DEVICE_COOKIE)?.value).toBe('signed');
  });
});
