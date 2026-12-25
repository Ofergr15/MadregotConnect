import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * ROLE-AUDIT S13: POST /api/admin/login checks ONE shared ADMIN_PASSWORD. The per-email throttle
 * alone let a script guess it by naming a new email on every try; a global counter now closes the
 * password path for everybody after MAX_GLOBAL_FAILURES wrong passwords in the window. Synthetic.
 */

const athlete = vi.fn(async (): Promise<{ data: Record<string, unknown> }> => ({ data: { id: 'a1', email: 'boss@x.test', name: 'Boss', role: 'admin', group_id: null } }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: athlete }) }) }) }),
}));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({}) }));
vi.mock('@/lib/auth/synthetic-session', () => ({ createSyntheticSession: async () => ({ session: { access_token: 't' }, error: null }) }));
vi.mock('@/lib/auth/device-token', () => ({ DEVICE_COOKIE: 'd', DEVICE_COOKIE_OPTIONS: {}, signDeviceToken: () => null }));

const { POST } = await import('@/app/api/admin/login/route');
const throttle = await import('@/lib/auth/password-login-throttle');
const login = (email: string, password: string) =>
  POST(new NextRequest('http://x/api/admin/login', { method: 'POST', body: JSON.stringify({ email, password }) }));

describe('POST /api/admin/login throttle', () => {
  beforeEach(() => {
    vi.stubEnv('ADMIN_PASSWORD', 'right-one');
    throttle.resetLoginThrottle();
    athlete.mockClear();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  it('a right password still signs in', async () => {
    expect((await login('boss@x.test', 'right-one')).status).toBe(200);
  });

  it('somebody who was removed gets no session, whatever role is on the row', async () => {
    athlete.mockResolvedValueOnce({ data: { id: 'a1', email: 'boss@x.test', name: 'Boss', role: 'coach', group_id: null, status: 'removed' } });
    const res = await login('boss@x.test', 'right-one');
    expect(res.status).toBe(403);
    expect(await res.json()).not.toHaveProperty('session');
  });

  it('per email: the 6th try for one email is 429', async () => {
    for (let i = 0; i < throttle.MAX_ATTEMPTS; i++) expect((await login('boss@x.test', `guess${i}`)).status).toBe(401);
    expect((await login('boss@x.test', 'right-one')).status).toBe(429);
  });

  it('global: wrong passwords spread over many emails close the password path for everybody', async () => {
    for (let i = 0; i < throttle.MAX_GLOBAL_FAILURES; i++) {
      expect((await login(`spray${i}@x.test`, 'guess')).status).toBe(401);
    }
    const res = await login('boss@x.test', 'right-one');
    expect(res.status).toBe(429);
    expect(athlete).not.toHaveBeenCalled();
  });

  it('the global window ends', () => {
    const t0 = 1_000_000;
    for (let i = 0; i < throttle.MAX_GLOBAL_FAILURES; i++) throttle.recordFailedAttempt(`e${i}`, t0);
    expect(throttle.isThrottled('someone-new', t0 + 1)).toBe(true);
    expect(throttle.isThrottled('someone-new', t0 + throttle.WINDOW_MS + 1)).toBe(false);
  });
});
