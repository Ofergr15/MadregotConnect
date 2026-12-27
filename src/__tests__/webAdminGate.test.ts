import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * מדרגות web step 1: GET /api/admin/web-admin/access opens the desktop panel only for a
 * JWT-verified staff caller with flag `web_admin` on for THEM. Real staff gate; only the
 * session and the flag read are faked.
 */
let user: any;
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => (user ? { ok: true, user } : { ok: false, status: 401 }),
  authError: () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
const flag = vi.fn();
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: (...a: unknown[]) => flag(...a) }));

const { GET } = await import('@/app/api/admin/web-admin/access/route');
const { FEATURES } = await import('@/lib/features/flags');

const runner = { email: 'r@x', isSuperUser: false, canApprove: false, isStaff: false, athleteId: 'a1', role: 'runner', isCoreRunner: false };
const coach = { ...runner, email: 'c@x', athleteId: 'c1', role: 'coach', isStaff: true };
const academyCoach = { ...coach, athleteId: 'ac1', role: 'academy_coach' };
const req = (headers: Record<string, string> = { authorization: 'Bearer t' }) => new Request('http://x/api/admin/web-admin/access', { headers });

beforeEach(() => { user = null; flag.mockReset(); flag.mockResolvedValue(true); });

describe('web_admin flag', () => {
  it('exists and is off by default', () => {
    expect(FEATURES.web_admin.defaultEnabled).toBe(false);
  });
});

describe('GET /api/admin/web-admin/access', () => {
  it('401 without a session, and the flag is never read', async () => {
    expect((await GET(req({}))).status).toBe(401);
    expect(flag).not.toHaveBeenCalled();
  });

  it('a runner gets 403 even with the flag on, and the flag is never read', async () => {
    user = runner;
    expect((await GET(req())).status).toBe(403);
    expect(flag).not.toHaveBeenCalled();
  });

  it('an x-user-email header is not an identity', async () => {
    expect((await GET(req({ 'x-user-email': 'coach@x' }))).status).toBe(401);
  });

  it('staff with the flag off for them → 404', async () => {
    user = coach;
    flag.mockResolvedValue(false);
    const res = await GET(req());
    expect(res.status).toBe(404);
    expect(flag).toHaveBeenCalledWith('web_admin', 'c1');
  });

  it('a failed flag read fails closed (404)', async () => {
    user = coach;
    flag.mockRejectedValue(new Error('db down'));
    expect((await GET(req())).status).toBe(404);
  });

  it('staff with the flag on → 200 with role only', async () => {
    user = academyCoach;
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, role: 'academy_coach', isSuperUser: false });
    expect(flag).toHaveBeenCalledWith('web_admin', 'ac1');
  });

  it('a staff account with no athlete row resolves the flag as off', async () => {
    user = { ...coach, athleteId: null };
    flag.mockImplementation(async (_k: string, id: string | null) => !!id);
    expect((await GET(req())).status).toBe(404);
  });
});
