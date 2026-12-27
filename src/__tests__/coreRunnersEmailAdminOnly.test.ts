import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * ROLE-AUDIT S8 — GET /api/admin/core-runners: every athlete's email is for an admin only.
 *
 * The list stays staff-wide (a club coach opens הגרעין from Coach Tools and reads who is in, by
 * name and role chip), but the address goes only to the primary admin, an extra-role admin and
 * the super user. A runner is still refused. The real handler runs against a fake Supabase
 * client, both the migrated read and the pre-091 legacy read; synthetic data only.
 */

const ROWS = [
  { id: 'a-1', name: 'דנה', email: 'dana@example.com', role: 'runner', group_id: 'g-1', status: 'active', is_core_runner: true },
  { id: 'a-2', name: 'נוי', email: 'noy@example.com', role: 'coach', group_id: null, status: 'active', is_core_runner: false },
];
let migrated = true;

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => ({
      select: (cols: string) => ({
        // The club's switches (waiting_names_guarded): none is on.
        in: () => ({ eq: () => ({ eq: async () => ({ data: [], error: null }) }) }),
        order: async () => (cols.includes('is_core_runner') && !migrated
          ? { data: null, error: { code: '42703', message: 'column does not exist' } }
          : { data: ROWS.map(({ is_core_runner, ...r }) => (cols.includes('is_core_runner') ? { ...r, is_core_runner } : r)), error: null }),
      }),
    }),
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

const { GET } = await import('@/app/api/admin/core-runners/route');

const as = (c: Partial<Caller> & { role: string }) => {
  caller = { email: 'staff@example.com', athleteId: 'me', isStaff: true, isSuperUser: false, ...c };
};
type Row = { id: string; name: string; email: string | null; role: string; isCoreRunner: boolean };
const read = async () => {
  const res = await GET(new Request('https://madregot.app/api/admin/core-runners'));
  return { status: res.status, text: await res.clone().text(), body: (await res.json()) as { migrated?: boolean; athletes?: Row[] } };
};

beforeEach(() => { migrated = true; as({ role: 'coach' }); });

describe('S8: staff who are not admins get the core list without addresses', () => {
  for (const role of ['coach', 'academy_coach', 'academy_manager']) {
    for (const m of [true, false]) {
      it(`${role}${m ? '' : ' (before migration 091)'}: 200, names, roles and membership, no email anywhere`, async () => {
        migrated = m;
        as({ role });
        const { status, text, body } = await read();
        expect(status).toBe(200);
        expect(body.migrated).toBe(m);
        expect(text).not.toContain('@example.com');
        expect(body.athletes?.map((a) => [a.id, a.name, a.email, a.role])).toEqual([
          ['a-1', 'דנה', null, 'runner'],
          ['a-2', 'נוי', null, 'coach'],
        ]);
        if (m) expect(body.athletes?.map((a) => a.isCoreRunner)).toEqual([true, false]);
      });
    }
  }
  it('a runner is still refused outright', async () => {
    as({ role: 'runner', isStaff: false });
    expect((await read()).status).toBe(403);
  });
});

describe('S8: admins keep every address', () => {
  for (const [who, c] of [
    ['the primary admin', { role: 'admin' }],
    ['an extra-role admin', { role: 'coach', roles: ['coach', 'admin'] }],
    ['the super user', { role: 'runner', isStaff: false, isSuperUser: true }],
  ] as const) {
    it(who, async () => {
      as(c);
      const { status, body } = await read();
      expect(status).toBe(200);
      expect(body.athletes?.map((a) => a.email)).toEqual(['dana@example.com', 'noy@example.com']);
    });
  }
});
