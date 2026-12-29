// The super user's roles route while `super_user_all_roles` is off: as it was before that switch was there. This file passes on the commit before it too. FIXTURE rows only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

type Fail = NonNullable<Parameters<typeof createMemoryDb>[0]['fail']>;
let fail: Fail = () => null;
const db = createMemoryDb({ fail: (q) => fail(q), schema: {
  athletes: ['id', 'coach_id', 'academy_coach_id', 'name', 'email', 'role', 'extra_roles', 'status', 'approved', 'is_super_user', 'is_core_runner', 'is_test_account', 'is_academy', 'is_story_editor'],
  academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
  feature_enablements: ['id', 'feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
  feature_enablement_audit: ['id', 'feature', 'scope_type', 'scope_id', 'enabled', 'previous', 'set_by', 'set_by_name', 'set_at'],
  app_settings: ['key', 'value', 'updated_at'],
} });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
let caller: Record<string, unknown>;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<object>()), canGrantAdmin: (e?: string | null) => e === 'granter@example.test' }));
const told = vi.fn(async () => ({}));
vi.mock('@/lib/push', () => ({ notifyAthlete: told }));
vi.mock('@/lib/strava/whose', () => ({ stravaToCheck: async () => false }));

const { POST } = await import('@/app/api/admin/super/roles/route');
const rolesRoute = await import('@/app/api/admin/roles/route');
const usersRoute = await import('@/app/api/admin/users/route');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ME = id(1), MEMBER = id(2), ADMIN = id(3), ADMIN2 = id(4), TRAINEE = id(5);
const person = (who: string, name: string, over: Record<string, unknown> = {}) => ({
  id: who, coach_id: COACH_ID, academy_coach_id: null, name, email: `${who}@example.test`, role: 'runner', extra_roles: [], status: 'active', approved: true,
  is_super_user: false, is_core_runner: false, is_test_account: false, is_academy: false, is_story_editor: false, ...over,
});
const as = (over: Record<string, unknown> = {}) => { caller = { athleteId: ME, email: `${ME}@example.test`, role: 'runner', roles: ['runner'], isStaff: false, isSuperUser: true, canApprove: false, ...over }; };
const club = (feature: string, enabled = true) => ({ feature, scope_type: 'club', scope_id: '*', enabled });
const ADMIN_SWITCH = club('super_user_roles');
const row = (who: string) => db.tables.athletes.find((r) => r.id === who)!;
const writes = () => db.log.filter((l) => l.op !== 'select');
const post = async (body: Record<string, unknown>) => {
  const r = await POST(new Request('http://x/api/admin/super/roles', { method: 'POST', body: JSON.stringify({ role: 'admin', ...body }) }));
  return { status: r.status, cache: r.headers.get('cache-control'), body: (await r.json()) as Record<string, unknown> };
};
const give = (role: string, who = MEMBER, confirmName = 'Member One') => post({ athleteId: who, action: 'grant', confirmName, role });

beforeEach(() => {
  as(); fail = () => null; db.log.length = 0; told.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db.tables.athletes = [
    person(ME, 'Super One', { is_super_user: true }), person(MEMBER, 'Member One'), person(ADMIN, 'Admin One', { role: 'admin' }),
    person(ADMIN2, 'Admin Two', { role: 'coach', extra_roles: ['admin'] }), person(TRAINEE, 'Trainee One', { is_academy: true }),
  ];
  db.tables.academy_trainee_coaches = []; db.tables.feature_enablement_audit = []; db.tables.app_settings = [];
  db.tables.feature_enablements = [];
});

const put = (body: unknown) => new Request('http://x', { method: 'PUT', body: JSON.stringify(body) });
const OTHER = ['coach', 'academy_coach', 'academy_manager'];

describe('super_user_all_roles off', () => {
  it.each(OTHER)('%s: 404 with both switches off, and 400 as an unknown role with the admin one on; nothing is written', async (role) => {
    expect(await give(role)).toMatchObject({ status: 404, body: { code: 'feature_off' } });
    db.tables.feature_enablements = [ADMIN_SWITCH, club('super_user_all_roles', false)];
    expect(await give(role)).toEqual({ status: 400, cache: 'private, no-store', body: { error: 'athleteId, role=admin, action=grant|revoke and confirmName are required', code: 'bad_request' } });
    expect(writes()).toEqual([]);
  });
  it('admin is given as before, also by a super user to themselves, and beside a role we do not know', async () => {
    db.tables.feature_enablements = [ADMIN_SWITCH];
    expect((await give('admin', ME, 'Super One')).status).toBe(200);
    Object.assign(row(MEMBER), { role: 'odd' });
    expect((await give('admin')).status).toBe(200);
  });
  it('admin is given when the session holds no address', async () => {
    db.tables.feature_enablements = [ADMIN_SWITCH];
    as({ email: null });
    expect((await give('admin')).status).toBe(200);
  });
});

describe('the two older routes give and take the other roles as before, whatever the switch says', () => {
  it.each([[[]], [[club('super_user_all_roles', false)]], [[club('super_user_all_roles')]]])('%j', async (rows) => {
    db.tables.feature_enablements = rows;
    as({ role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: false, email: 'granter@example.test' });
    for (const role of OTHER) {
      expect((await rolesRoute.PUT(put({ athleteId: MEMBER, roles: [role] }))).status).toBe(200);
      expect((await rolesRoute.PUT(put({ athleteId: MEMBER, roles: [] }))).status).toBe(200);
    }
    expect((await usersRoute.PUT(put({ email: row(MEMBER).email, role: 'coach' }))).status).toBe(200);
    expect(row(MEMBER).role).toBe('coach');
    expect(db.tables.feature_enablement_audit).toEqual([]);
  });
});
