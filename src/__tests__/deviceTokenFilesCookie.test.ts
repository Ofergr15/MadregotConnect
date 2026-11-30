import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// Exposure review (#246): the login-time `mc_files` step in POST /api/auth/device-token.
// The private-file cookie is minted only for a verified, approved, active account, and it
// carries only "member" / "staff".

type User = { email: string; membership: string; athleteStatus: string | null; isStaff: boolean; isSuperUser: boolean };
const h = vi.hoisted(() => ({ auth: null as null | { ok: true; user: User } | { ok: false; status: number; error: string } }));
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => h.auth,
  authError: (r: { status: number; error: string }) => new Response(JSON.stringify({ error: r.error }), { status: r.status }),
}));

const { POST } = await import('@/app/api/auth/device-token/route');
const { FILES_COOKIE, verifyFilesCookie } = await import('@/lib/storage/file-access');
const { DEVICE_COOKIE } = await import('@/lib/auth/device-token');

const KEY = 'k'.repeat(48);
const ORIG = process.env.ENCRYPTION_KEY;
beforeEach(() => { process.env.ENCRYPTION_KEY = KEY; });
afterEach(() => { process.env.ENCRYPTION_KEY = ORIG; });

const user = (o: Partial<User> = {}): User => ({ email: 'r@x.com', membership: 'member', athleteStatus: 'active', isStaff: false, isSuperUser: false, ...o });
const call = async (u: User | null) => {
  h.auth = u ? { ok: true, user: u } : { ok: false, status: 401, error: 'unauthorized' };
  const res = await POST(new NextRequest('http://x/api/auth/device-token', { method: 'POST' }));
  const setCookie = res.headers.getSetCookie?.() ?? [];
  const files = setCookie.find((c) => c.startsWith(`${FILES_COOKIE}=`)) ?? null;
  const value = files ? decodeURIComponent(files.split(';')[0].slice(FILES_COOKIE.length + 1)) : null;
  return { res, setCookie, files, level: verifyFilesCookie(value) };
};

describe('POST /api/auth/device-token — the mc_files step', () => {
  it('signed out: 401, no cookie of any kind', async () => {
    const { res, setCookie } = await call(null);
    expect(res.status).toBe(401);
    expect(setCookie).toEqual([]);
  });

  it('pending (unapproved) account: device cookie only, no files cookie', async () => {
    const { res, setCookie, files } = await call(user({ membership: 'pending' }));
    expect(res.status).toBe(200);
    expect(setCookie.some((c) => c.startsWith(`${DEVICE_COOKIE}=`))).toBe(true);
    expect(files).toBeNull();
  });

  it('inactive account: no files cookie', async () => {
    expect((await call(user({ athleteStatus: 'inactive' }))).files).toBeNull();
  });

  it('active member: an httpOnly files cookie scoped to /api/files that says "member"', async () => {
    const { files, level } = await call(user());
    expect(level).toBe('member');
    expect(files).toMatch(/HttpOnly/i);
    expect(files).toMatch(/Path=\/api\/files/);
    expect(files).not.toContain('r@x.com');
  });

  it('staff and the super user get "staff"', async () => {
    expect((await call(user({ isStaff: true }))).level).toBe('staff');
    expect((await call(user({ isSuperUser: true }))).level).toBe('staff');
  });

  it('no usable ENCRYPTION_KEY: no files cookie (and the device step says so)', async () => {
    process.env.ENCRYPTION_KEY = 'short';
    const { res, files } = await call(user());
    expect(res.status).toBe(500);
    expect(files).toBeNull();
  });
});
