import { beforeEach, describe, expect, it, vi } from 'vitest';

/** GET /api/academy/viewer — who the academy screen is drawn for (synthetic users only). */

type User = Record<string, unknown>;
const session: { result: { ok: true; user: User } | { ok: false; status: number; error: string } } = {
  result: { ok: false, status: 401, error: 'Authentication required' },
};
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => session.result,
  authError: (r: { status: number; error: string }) => Response.json({ error: r.error }, { status: r.status }),
}));

const { GET } = await import('@/app/api/academy/viewer/route');
const call = async () => {
  const res = await GET(new Request('http://x/api/academy/viewer'));
  return { status: res.status, body: await res.json() };
};
const user = (over: User = {}): User => ({
  athleteId: 'a-1', name: 'Test Runner', role: 'runner', roles: undefined, isStaff: false, isSuperUser: false, ...over,
});

describe('GET /api/academy/viewer', () => {
  beforeEach(() => { session.result = { ok: false, status: 401, error: 'Authentication required' }; });

  it('refuses a caller with no session', async () => {
    expect((await call()).status).toBe(401);
  });

  it('describes a plain runner; roles falls back to the primary role', async () => {
    session.result = { ok: true, user: user() };
    const { status, body } = await call();
    expect(status).toBe(200);
    expect(body).toEqual({
      athleteId: 'a-1', name: 'Test Runner', role: 'runner', roles: ['runner'],
      isStaff: false, isManager: false, viewingAs: false,
    });
  });

  it('keeps extra roles and flags the academy manager seat', async () => {
    session.result = { ok: true, user: user({ role: 'runner', roles: ['runner', 'academy_manager'] }) };
    const { body } = await call();
    expect(body.roles).toEqual(['runner', 'academy_manager']);
    expect(body.isManager).toBe(true);
  });

  it('treats an admin and the super user as manager, a plain coach as not', async () => {
    session.result = { ok: true, user: user({ role: 'admin', isStaff: true }) };
    expect((await call()).body.isManager).toBe(true);
    session.result = { ok: true, user: user({ role: 'runner', isSuperUser: true }) };
    expect((await call()).body.isManager).toBe(true);
    session.result = { ok: true, user: user({ role: 'coach', isStaff: true }) };
    const coach = (await call()).body;
    expect(coach.isManager).toBe(false);
    expect(coach.isStaff).toBe(true);
  });

  it('reports viewingAs only while the super user views as someone, and never leaks who', async () => {
    session.result = { ok: true, user: user({ viewingAsBy: 'owner-id' }) };
    const { body } = await call();
    expect(body.viewingAs).toBe(true);
    expect(JSON.stringify(body)).not.toContain('owner-id');
  });
});
