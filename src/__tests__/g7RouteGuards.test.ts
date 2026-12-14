import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';

/**
 * Owner-approved exposure change (03.12, CLAUDE.md "Recorded exposure change"): four GETs the
 * native app and the web call that never asked for a session.
 *   requireMember: GET /api/practice-videos, GET /api/reminder-config
 *   requireStaff:  GET /api/badges, GET /api/admin/mobile-tab-permissions
 * The REAL gates in lib/auth/self-or-staff.ts run here; only the session read underneath them
 * (requireSession), maintenance and the DB are mocked. Anonymous → 401 without a DB read, a
 * member → 200 on the member routes and 403 on the staff routes, staff → 200 everywhere.
 */

type Who = 'anon' | 'member' | 'staff';
let who: Who = 'anon';
let reads = 0;

const user = (staff: boolean) => ({
  email: staff ? 'coach@example.com' : 'runner@example.com',
  isSuperUser: false,
  canApprove: false,
  isStaff: staff,
  athleteId: staff ? null : 'a1',
  role: staff ? 'coach' : 'runner',
  isCoreRunner: false,
});

vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => (who === 'anon' ? { ok: false, status: 401, error: 'Unauthorized' } : { ok: true, user: user(who === 'staff') }),
  authError: (a: { status?: number }) => NextResponse.json({ error: 'Unauthorized' }, { status: a.status ?? 401 }),
}));
vi.mock('@/lib/maintenance', () => ({
  readMaintenance: async () => null,
  maintenanceBlocks: () => false,
}));
vi.mock('@/lib/auth/require-approver', () => ({
  requireApprover: async () => ({ denied: NextResponse.json({ error: 'no' }, { status: 403 }) }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const row =
        table === 'badges' ? [{ id: 'b1', code: 'first', active: false }]
        : table === 'role_mobile_tab_permissions' ? [{ role: 'runner', tab: 'feed', enabled: true }]
        : null;
      const q: Record<string, unknown> = {
        select: () => q,
        eq: () => q,
        order: () => q,
        maybeSingle: async () => { reads += 1; return { data: null, error: null }; },
        then: (r: (v: unknown) => unknown) => { reads += 1; return Promise.resolve({ data: row, error: null }).then(r); },
      };
      return q;
    },
  }),
}));

const ROUTES = {
  'practice-videos': { load: () => import('@/app/api/practice-videos/route'), gate: 'member' },
  'reminder-config': { load: () => import('@/app/api/reminder-config/route'), gate: 'member' },
  badges: { load: () => import('@/app/api/badges/route'), gate: 'staff' },
  'admin/mobile-tab-permissions': { load: () => import('@/app/api/admin/mobile-tab-permissions/route'), gate: 'staff' },
} as const;

const req = (path: string) =>
  new Request(`https://madregot.app/api/${path}`, who === 'anon' ? {} : { headers: { authorization: 'Bearer h.p.s' } });

beforeEach(() => { who = 'anon'; reads = 0; vi.resetModules(); });

describe.each(Object.entries(ROUTES))('GET /api/%s', (path, { load, gate }) => {
  it('refuses an anonymous caller with 401, without touching the DB', async () => {
    const { GET } = await load();
    const res = await GET(req(path));
    expect(res.status).toBe(401);
    expect(reads).toBe(0);
  });

  it(gate === 'member' ? 'answers a member' : 'refuses a member with 403 staff_required', async () => {
    who = 'member';
    const { GET } = await load();
    const res = await GET(req(path));
    if (gate === 'member') {
      expect(res.status).toBe(200);
    } else {
      expect(res.status).toBe(403);
      expect((await res.json()).code).toBe('staff_required');
      expect(reads).toBe(0);
    }
  });

  it('answers staff', async () => {
    who = 'staff';
    const { GET } = await load();
    const res = await GET(req(path));
    expect(res.status).toBe(200);
  });
});

describe('the gates are not bypassed by a warm memo', () => {
  it('reminder-config: a memo warmed by a member does not answer an anonymous caller', async () => {
    const { GET } = await ROUTES['reminder-config'].load();
    who = 'member';
    expect((await GET(req('reminder-config'))).status).toBe(200);
    who = 'anon';
    expect((await GET(req('reminder-config'))).status).toBe(401);
  });

  it('badges: staff read the inactive catalogue the public no longer sees', async () => {
    who = 'staff';
    const { GET } = await ROUTES.badges.load();
    const body = await (await GET(req('badges'))).json();
    expect(body.badges).toEqual([{ id: 'b1', code: 'first', active: false }]);
  });
});
