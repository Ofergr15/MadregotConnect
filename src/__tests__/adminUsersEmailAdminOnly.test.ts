import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * ROLE-AUDIT S6 — GET /api/admin/users: every member's email is for an admin only.
 *
 * The roster stays staff-wide (a club coach opens User Manager, the Garmin history repair and
 * the notification picker from Coach Tools, all by id and name), but the address goes only to
 * the primary admin, an extra-role admin and the super user. A runner is still refused. The real
 * handler runs against a fake Supabase client; synthetic data only.
 */

const ROWS = [
  { id: 'a-1', email: 'dana@example.com', name: 'דנה', role: 'runner', approved: true, garmin_auth: null, strava_auth: '<encrypted>', is_academy: false },
  { id: 'a-2', email: 'trainee@example.com', name: 'נוי', role: 'runner', approved: true, garmin_auth: null, strava_auth: null, is_academy: true },
];

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => ({ select: () => ({ order: async () => ({ data: ROWS, error: null }) }) }),
  }),
}));
vi.mock('@/lib/maintenance', async (orig) => ({
  ...(await orig<typeof import('@/lib/maintenance')>()),
  readMaintenance: async () => ({ on: false, allow: [] }),
}));

type Caller = { email: string; athleteId: string; isStaff: boolean; isSuperUser: boolean; role: string; roles?: readonly string[] };
let caller: Caller;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));

const { GET } = await import('@/app/api/admin/users/route');

const as = (c: Partial<Caller> & { role: string }) => {
  caller = { email: 'staff@example.com', athleteId: 'me', isStaff: true, isSuperUser: false, ...c };
};
const read = async () => {
  const res = await GET(new Request('https://madregot.app/api/admin/users') as never);
  return { status: res.status, text: await res.clone().text(), body: (await res.json()) as { users?: Array<{ id: string; name: string; email: string | null; isAcademy?: boolean; hasWatch?: boolean }> } };
};

beforeEach(() => as({ role: 'coach' }));

describe('S6: staff who are not admins get the roster without addresses', () => {
  for (const role of ['coach', 'academy_coach', 'academy_manager']) {
    it(`${role}: 200, ids and names, no email anywhere in the answer`, async () => {
      as({ role });
      const { status, text, body } = await read();
      expect(status).toBe(200);
      expect(text).not.toContain('@example.com');
      expect(body.users?.map((u) => [u.id, u.name, u.email])).toEqual([['a-1', 'דנה', null], ['a-2', 'נוי', null]]);
      // What the coach's screens use is still there.
      expect(body.users?.map((u) => u.hasWatch)).toEqual([true, false]);
      expect(body.users?.map((u) => u.isAcademy)).toEqual([false, true]);
    });
  }
  it('a runner is still refused outright', async () => {
    as({ role: 'runner', isStaff: false });
    expect((await read()).status).toBe(403);
  });
});

describe('S6: admins keep every address', () => {
  for (const [who, c] of [
    ['the primary admin', { role: 'admin' }],
    ['an extra-role admin', { role: 'coach', roles: ['coach', 'admin'] }],
    ['the super user', { role: 'runner', isStaff: false, isSuperUser: true }],
  ] as const) {
    it(who, async () => {
      as(c);
      const { status, body } = await read();
      expect(status).toBe(200);
      expect(body.users?.map((u) => u.email)).toEqual(['dana@example.com', 'trainee@example.com']);
    });
  }
});
