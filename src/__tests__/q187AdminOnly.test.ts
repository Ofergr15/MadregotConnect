import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextResponse } from 'next/server';

/**
 * Q-187 (owner decision 18.12, decisions-log): the club-wide management writes are admin-only —
 * the super user or an account holding `admin`, off the verified JWT. One check per route that
 * changed; the per-route suites (adminUsersRoleMatrix, scheduledComposer*, staffWriteAuthz) cover the rest.
 */
let caller: { denied: Response | null; caller: Record<string, unknown> } = { denied: null, caller: {} };
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => caller,
  requireStaff: async () => null,
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => { throw new Error('must not reach the database'); } }));

const who = (role: string, extra: Record<string, unknown> = {}) =>
  ({ denied: null, caller: { athleteId: role, email: `${role}@x.test`, role, roles: [role], isStaff: role !== 'runner', isSuperUser: false, canApprove: false, ...extra } });

describe('isAdminCaller', () => {
  it('admits the super user and the admin role (primary or extra), nobody else', async () => {
    const { isAdminCaller } = await import('@/lib/auth/require-admin');
    expect(isAdminCaller({ isSuperUser: true, role: 'runner' })).toBe(true);
    expect(isAdminCaller({ role: 'admin' })).toBe(true);
    expect(isAdminCaller({ role: 'coach', roles: ['coach', 'admin'] })).toBe(true);
    expect(isAdminCaller({ role: 'coach', roles: ['coach'] })).toBe(false);
    expect(isAdminCaller({ role: 'academy_coach' })).toBe(false);
    expect(isAdminCaller(null)).toBe(false);
  });
});

describe('Q-187 routes refuse staff who are not admins before touching the database', () => {
  beforeEach(() => { vi.resetModules(); });

  it('PUT /api/admin/users (role change): coach 403', async () => {
    caller = who('coach');
    const { PUT } = await import('@/app/api/admin/users/route');
    const res = await PUT(new Request('http://x/api/admin/users', { method: 'PUT', body: JSON.stringify({ email: 'r@x.test', role: 'coach' }) }));
    expect(res.status).toBe(403);
  });

  it('DELETE /api/admin/users: an approver coach 403', async () => {
    caller = who('coach', { canApprove: true });
    const { DELETE } = await import('@/app/api/admin/users/route');
    const res = await DELETE(new Request('http://x/api/admin/users?email=r@x.test', { method: 'DELETE' }));
    expect(res.status).toBe(403);
  });

  it('PUT /api/admin/mobile-tab-permissions: academy coach 403', async () => {
    caller = who('academy_coach');
    const { PUT } = await import('@/app/api/admin/mobile-tab-permissions/route');
    const res = await PUT(new Request('http://x/api/admin/mobile-tab-permissions', { method: 'PUT', body: JSON.stringify({ role: 'runner', tab: 'feed', enabled: false }) }));
    expect(res.status).toBe(403);
  });

  it('POST /api/admin/content/surveys/[id]: an approver coach 403', async () => {
    caller = who('coach', { canApprove: true });
    const { POST } = await import('@/app/api/admin/content/surveys/[id]/route');
    const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ action: 'close' }) }), { params: Promise.resolve({ id: 's1' }) });
    expect(res.status).toBe(403);
  });

  it.each(['academy_coach', 'coach'])('DELETE /api/admin/users: %s 403', async (r) => {
    caller = who(r);
    const { DELETE } = await import('@/app/api/admin/users/route');
    const res = await DELETE(new Request('http://x/api/admin/users?email=r@x.test', { method: 'DELETE' }));
    expect(res.status).toBe(403);
  });

  it('PUT /api/admin/tab-permissions (web nav): approver coach 403', async () => {
    caller = who('coach', { canApprove: true });
    const { PUT } = await import('@/app/api/admin/tab-permissions/route');
    const res = await PUT(new Request('http://x/api/admin/tab-permissions', { method: 'PUT', body: JSON.stringify({ role: 'runner', tab: 'feed', enabled: false }) }));
    expect(res.status).toBe(403);
  });

  it('PUT /api/admin/core-runners (גרעין + legacy role): coach 403', async () => {
    caller = who('coach');
    const { PUT } = await import('@/app/api/admin/core-runners/route');
    const res = await PUT(new Request('http://x/api/admin/core-runners', { method: 'PUT', body: JSON.stringify({ athleteId: 'a1', isCoreRunner: false }) }));
    expect(res.status).toBe(403);
  });

  it('a verifier refusal passes straight through', async () => {
    caller = { denied: NextResponse.json({ error: 'x' }, { status: 401 }), caller: {} };
    const { PUT } = await import('@/app/api/admin/mobile-tab-permissions/route');
    expect((await PUT(new Request('http://x', { method: 'PUT', body: '{}' }))).status).toBe(401);
  });
});
