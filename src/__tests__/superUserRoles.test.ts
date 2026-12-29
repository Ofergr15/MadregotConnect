// POST /api/admin/super/roles: admin given and taken by the super user alone, named, recorded; and the older routes with the switch on. FIXTURE rows only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID, PROTECTED_EMAILS, SUPER_USER_EMAIL } from '@/lib/constants';
import { FEATURES, isAdminOnlyFeature, isFeatureKey, SERVER_READ_FEATURES } from '@/lib/features/flags';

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
const club = (enabled: boolean) => ({ feature: 'super_user_roles', scope_type: 'club', scope_id: '*', enabled });
const row = (who: string) => db.tables.athletes.find((r) => r.id === who)!;
const lines = () => db.tables.feature_enablement_audit.map((r) => [r.feature, r.scope_type, r.scope_id, r.previous, r.enabled, r.set_by, r.set_by_name]);
const writes = () => db.log.filter((l) => l.op !== 'select');
const post = async (body: Record<string, unknown>) => {
  const r = await POST(new Request('http://x/api/admin/super/roles', { method: 'POST', body: JSON.stringify({ role: 'admin', ...body }) }));
  return { status: r.status, cache: r.headers.get('cache-control'), body: (await r.json()) as Record<string, unknown> };
};
const give = (who = MEMBER, confirmName = 'Member One') => post({ athleteId: who, action: 'grant', confirmName });
const take = (who = ADMIN, confirmName = 'Admin One') => post({ athleteId: who, action: 'revoke', confirmName });

beforeEach(() => {
  as(); fail = () => null; db.log.length = 0; told.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db.tables.athletes = [
    person(ME, 'Super One', { is_super_user: true }), person(MEMBER, 'Member One'), person(ADMIN, 'Admin One', { role: 'admin' }),
    person(ADMIN2, 'Admin Two', { role: 'coach', extra_roles: ['admin'] }), person(TRAINEE, 'Trainee One', { is_academy: true }),
  ];
  db.tables.academy_trainee_coaches = []; db.tables.feature_enablement_audit = []; db.tables.app_settings = [];
  db.tables.feature_enablements = [club(true)];
});

describe('who may', () => {
  it.each(['runner', 'coach', 'academy_manager', 'admin'])('%s: 403 whatever the body says, nothing read', async (role) => {
    as({ role, roles: [role], isStaff: true, isSuperUser: false, canApprove: true, email: 'granter@example.test' });
    expect(await post({ athleteId: MEMBER, action: 'grant', confirmName: 'Member One', isSuperUser: true, caller: { isSuperUser: true } })).toMatchObject({ status: 403, cache: 'private, no-store', body: { code: 'owner_only' } });
    expect(db.log).toEqual([]);
  });
  it('a super user who is viewing as somebody, or who has no row to name in the record: 403', async () => {
    as({ viewingAsBy: 'x' });
    expect((await give()).status).toBe(403);
    as({ athleteId: null });
    expect((await give()).status).toBe(403);
    expect(db.log).toEqual([]);
  });
  it('the switch: off by default, admin-only, not named to members; off = 404, a row for one person is not enough, not read = 503', async () => {
    expect(FEATURES.super_user_roles.defaultEnabled).toBe(false);
    expect(isAdminOnlyFeature('super_user_roles')).toBe(true);
    expect(SERVER_READ_FEATURES).toContain('super_user_roles');
    for (const rows of [[], [club(false)], [{ ...club(true), scope_type: 'athlete', scope_id: ME }]]) {
      db.tables.feature_enablements = rows;
      expect((await give()).status).toBe(404);
    }
    fail = (q) => (q.table === 'feature_enablements' ? { message: 'timeout' } : null);
    expect((await give()).status).toBe(503);
    expect(writes()).toEqual([]);
  });
});

describe('the request names the person', () => {
  it('another name, no name, another role or action, no real id: nothing changes', async () => {
    expect(await give(MEMBER, 'Admin One')).toMatchObject({ status: 409, body: { code: 'name_mismatch' } });
    for (const body of [
      { athleteId: MEMBER, action: 'grant' }, { athleteId: MEMBER, action: 'grant', confirmName: ' ' }, { athleteId: 'x', action: 'grant', confirmName: 'Member One' },
      { athleteId: MEMBER, action: 'set', confirmName: 'Member One' }, { athleteId: MEMBER, action: 'grant', confirmName: 'Member One', role: 'coach' },
    ]) expect(await post(body)).toMatchObject({ status: 400, body: { code: 'bad_request' } });
    expect((await give(id(99), 'Nobody')).status).toBe(404);
    row(MEMBER).name = '';
    expect((await give(MEMBER, '-')).status).toBe(409);
    expect(writes()).toEqual([]);
  });
  it('the answer to a wrong name does not say the right one', async () => {
    expect(JSON.stringify((await give(MEMBER, 'Other')).body)).not.toContain('Member One');
  });
});

describe('giving', () => {
  it('admin is on, the other roles stay, one line is written first, and nobody is told', async () => {
    Object.assign(row(MEMBER), { role: 'coach', extra_roles: ['academy_coach'] });
    expect(await give(MEMBER, '  Member   One ')).toMatchObject({ status: 200, cache: 'private, no-store', body: { success: true, changed: true, roles: ['coach', 'academy_coach', 'admin'] } });
    expect(row(MEMBER)).toMatchObject({ role: 'admin', extra_roles: ['coach', 'academy_coach'] });
    expect(lines()).toEqual([['role:admin', 'athlete', MEMBER, false, true, ME, null]]);
    expect(writes().map((w) => w.table)).toEqual(['feature_enablement_audit', 'athletes']);
    expect(told).not.toHaveBeenCalled();
  });
  it('the record is not a switch: no switch screen can list it', () => expect(isFeatureKey('role:admin')).toBe(false));
  it('held already: nothing is written', async () => {
    expect(await give(ADMIN2, 'Admin Two')).toMatchObject({ status: 200, body: { changed: false } });
    expect(writes()).toEqual([]);
  });
  it('the core squad kept as the old role value stays', async () => {
    row(MEMBER).role = 'core_runner';
    await give();
    expect(row(MEMBER)).toMatchObject({ role: 'admin', is_core_runner: true });
  });
  it.each([{ status: 'invited' }, { status: 'removed' }, { status: 'paused' }, { approved: false }, { is_test_account: true }])('not to %o', async (over) => {
    Object.assign(row(MEMBER), over);
    expect(await give()).toMatchObject({ status: 409, body: { code: 'not_active' } });
    expect(writes()).toEqual([]);
  });
});

describe('taking', () => {
  it('off as the role and beside it, the rest stays, one line', async () => {
    expect(await take(ADMIN2, 'Admin Two')).toMatchObject({ status: 200, body: { changed: true, roles: ['coach'] } });
    expect(row(ADMIN2)).toMatchObject({ role: 'coach', extra_roles: [] });
    expect(await take()).toMatchObject({ status: 400, body: { code: 'last_admin' } });
    expect(row(ADMIN).role).toBe('admin');
    expect(lines()).toEqual([['role:admin', 'athlete', ADMIN2, true, false, ME, null]]);
  });
  it('never from oneself, also by a second row at the same address', async () => {
    row(ME).role = 'admin';
    expect(await take(ME, 'Super One')).toMatchObject({ status: 400, body: { code: 'yourself' } });
    row(ADMIN).email = String(row(ME).email).toUpperCase();
    expect(await take()).toMatchObject({ status: 400, body: { code: 'yourself' } });
    expect(writes()).toEqual([]);
  });
  it('never from the last super user; from another one, yes', async () => {
    row(ADMIN).is_super_user = true;
    row(ME).status = 'paused';
    expect(await take()).toMatchObject({ status: 400, body: { code: 'last_super_user' } });
    expect(writes()).toEqual([]);
    row(ME).status = 'active';
    expect((await take()).status).toBe(200);
    expect(row(ADMIN)).toMatchObject({ role: 'runner', is_super_user: true });
  });
  it.each([SUPER_USER_EMAIL, PROTECTED_EMAILS[0]])('never from an account whose rights are in the code', async (email) => {
    row(ADMIN).email = email;
    expect(await take()).toMatchObject({ status: 403, body: { code: 'protected' } });
    expect(writes()).toEqual([]);
  });
  it('an admin who coaches trainees through that role alone: first the trainees', async () => {
    db.tables.academy_trainee_coaches = [{ athlete_id: TRAINEE, coach_id: ADMIN }];
    expect(await take()).toMatchObject({ status: 409, body: { code: 'has_trainees', trainees: 1 } });
    expect(writes()).toEqual([]);
    row(ADMIN).extra_roles = ['academy_coach'];
    expect((await take()).status).toBe(200);
    expect(row(ADMIN)).toMatchObject({ role: 'academy_coach', extra_roles: [] });
  });
  it('two at one moment: the last admin comes back, and a second line says so', async () => {
    fail = (q) => { if (q.table === 'athletes' && q.op === 'update' && row(ADMIN2).extra_roles.length) Object.assign(row(ADMIN2), { extra_roles: [] }); return null; };
    expect(await take()).toMatchObject({ status: 400, body: { code: 'last_admin' } });
    expect(row(ADMIN).role).toBe('admin');
    expect(lines().map((l) => [l[3], l[4]])).toEqual([[true, false], [false, true]]);
  });
});

describe('the record and the change go together', () => {
  it('not recorded: not changed', async () => {
    fail = (q) => (q.table === 'feature_enablement_audit' ? { message: 'timeout' } : null);
    expect(await give()).toMatchObject({ status: 503, body: { code: 'not_recorded' } });
    expect(row(MEMBER).role).toBe('runner');
  });
  it('not saved: a second line says it is as before', async () => {
    fail = (q) => (q.table === 'athletes' && q.op === 'update' ? { message: 'timeout' } : null);
    expect(await give()).toMatchObject({ status: 500, body: { code: 'not_saved' } });
    expect(lines().map((l) => [l[3], l[4]])).toEqual([[false, true], [true, false]]);
  });
  it('saved, and only the answer was lost: it is done', async () => {
    fail = (q) => { if (q.table === 'athletes' && q.op === 'update') { Object.assign(row(MEMBER), { role: 'admin' }); return { message: 'socket hang up' }; } return null; };
    expect(await give()).toMatchObject({ status: 200, body: { changed: true } });
    expect(lines()).toHaveLength(1);
  });
  it('the roles changed between the read and the save: theirs stay', async () => {
    fail = (q) => { if (q.table === 'feature_enablement_audit') row(MEMBER).role = 'coach'; return null; };
    expect(await give()).toMatchObject({ status: 409, body: { code: 'roles_changed', roles: ['coach'] } });
    expect(row(MEMBER).role).toBe('coach');
    expect(lines()).toHaveLength(2);
  });
  it('a check that could not be read: nothing changes', async () => {
    fail = (q) => (q.table === 'athletes' && q.filters.some((f) => f.includes('admin')) ? { message: 'timeout' } : null);
    expect((await take()).status).toBe(500);
    expect(writes()).toEqual([]);
  });
});

describe('the two older routes', () => {
  const put = (body: unknown) => new Request('http://x', { method: 'PUT', body: JSON.stringify(body) });
  const byRoles = async (athleteId: string, roles: string[]) => { const r = await rolesRoute.PUT(put({ athleteId, roles })); return { status: r.status, code: (await r.json()).code }; };
  const byUsers = async (who: string, role: string) => { const r = await usersRoute.PUT(put({ email: row(who).email, role })); return { status: r.status, code: (await r.json()).code }; };
  const clubAccount = () => as({ role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: false, email: 'granter@example.test' });

  it('switch off: as before', async () => {
    db.tables.feature_enablements = [];
    clubAccount();
    expect((await byRoles(MEMBER, ['admin'])).status).toBe(200);
    expect((await byUsers(MEMBER, 'coach')).status).toBe(200);
    expect(lines()).toEqual([]);
  });
  it('switch on: neither gives or takes admin, for the club account and for the super user; other roles as before', async () => {
    for (const who of [clubAccount, () => as()]) {
      who();
      expect(await byRoles(MEMBER, ['admin'])).toEqual({ status: 409, code: 'use_super_roles' });
      expect(await byRoles(ADMIN2, ['coach'])).toEqual({ status: 409, code: 'use_super_roles' });
    }
    clubAccount();
    expect(await byUsers(MEMBER, 'admin')).toEqual({ status: 409, code: 'use_super_roles' });
    expect(await byUsers(ADMIN2, 'coach')).toEqual({ status: 409, code: 'use_super_roles' });
    expect(writes()).toEqual([]);
    expect((await byRoles(MEMBER, ['coach'])).status).toBe(200);
    expect((await byRoles(ADMIN2, ['coach', 'academy_coach', 'admin'])).status).toBe(200);
  });
  it('the switch not read: admin is not given; another role is', async () => {
    fail = (q) => (q.table === 'feature_enablements' ? { message: 'timeout' } : null);
    clubAccount();
    expect(await byRoles(MEMBER, ['admin'])).toEqual({ status: 503, code: 'read_failed' });
    expect(await byUsers(MEMBER, 'admin')).toEqual({ status: 503, code: 'read_failed' });
    expect((await byRoles(MEMBER, ['coach'])).status).toBe(200);
  });
});
