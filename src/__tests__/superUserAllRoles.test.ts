// POST /api/admin/super/roles with `super_user_all_roles` on: coach, academy coach and academy manager, given and taken by the super user alone, recorded. FIXTURE rows only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID, PROTECTED_EMAILS, SUPER_USER_EMAIL } from '@/lib/constants';
import { FEATURES, isAdminOnlyFeature, isFeatureKey, SERVER_READ_FEATURES } from '@/lib/features/flags';

type Fail = NonNullable<Parameters<typeof createMemoryDb>[0]['fail']>;
let fail: Fail = () => null;
const db = createMemoryDb({ fail: (q) => fail(q), schema: {
  athletes: ['id', 'coach_id', 'avatar_url', 'academy_coach_id', 'name', 'email', 'role', 'extra_roles', 'status', 'approved', 'is_super_user', 'is_core_runner', 'is_test_account', 'is_academy', 'is_story_editor'],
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
const coaches = await import('@/app/api/academy/coaches/route');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ME = id(1), MEMBER = id(2), ADMIN = id(3), ADMIN2 = id(4), TRAINEE = id(5);
const person = (who: string, name: string, over: Record<string, unknown> = {}) => ({
  id: who, coach_id: COACH_ID, academy_coach_id: null, name, email: `${who}@example.test`, role: 'runner', extra_roles: [], status: 'active', approved: true,
  is_super_user: false, is_core_runner: false, is_test_account: false, is_academy: false, is_story_editor: false, ...over,
});
const as = (over: Record<string, unknown> = {}) => { caller = { athleteId: ME, email: `${ME}@example.test`, role: 'runner', roles: ['runner'], isStaff: false, isSuperUser: true, canApprove: false, ...over }; };
const club = (feature: string, enabled = true) => ({ feature, scope_type: 'club', scope_id: '*', enabled });
const ADMIN_SWITCH = club('super_user_roles'), OTHERS = club('super_user_all_roles');
const row = (who: string) => db.tables.athletes.find((r) => r.id === who)!;
const lines = () => db.tables.feature_enablement_audit.map((r) => [r.feature, r.scope_type, r.scope_id, r.previous, r.enabled, r.set_by, r.set_by_name]);
const writes = () => db.log.filter((l) => l.op !== 'select');
const post = async (body: Record<string, unknown>) => {
  const r = await POST(new Request('http://x/api/admin/super/roles', { method: 'POST', body: JSON.stringify({ role: 'admin', ...body }) }));
  return { status: r.status, cache: r.headers.get('cache-control'), body: (await r.json()) as Record<string, unknown> };
};
const give = (role: string, who = MEMBER, confirmName = 'Member One') => post({ athleteId: who, action: 'grant', confirmName, role });
const take = (role: string, who = MEMBER, confirmName = 'Member One') => post({ athleteId: who, action: 'revoke', confirmName, role });

beforeEach(() => {
  as(); fail = () => null; db.log.length = 0; told.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db.tables.athletes = [
    person(ME, 'Super One', { is_super_user: true }), person(MEMBER, 'Member One'), person(ADMIN, 'Admin One', { role: 'admin' }),
    person(ADMIN2, 'Admin Two', { role: 'coach', extra_roles: ['admin'] }), person(TRAINEE, 'Trainee One', { is_academy: true }),
  ];
  db.tables.academy_trainee_coaches = []; db.tables.feature_enablement_audit = []; db.tables.app_settings = [];
  db.tables.feature_enablements = [OTHERS];
});

const OTHER = ['coach', 'academy_coach', 'academy_manager'] as const;

describe('who may', () => {
  const callers = ['runner', 'core_runner', 'academy_user', 'viewer', 'coach', 'academy_coach', 'academy_manager', 'admin'];
  it.each(callers.flatMap((c) => [...OTHER, 'admin'].map((r) => [c, r])))('%s may not give or take %s', async (role, wanted) => {
    as({ role, roles: [role], isStaff: true, isSuperUser: false, canApprove: true, email: 'granter@example.test' });
    expect(await give(wanted)).toMatchObject({ status: 403, body: { code: 'owner_only' } });
    expect(await take(wanted)).toMatchObject({ status: 403, body: { code: 'owner_only' } });
    expect(db.log).toEqual([]);
  });
  it.each(['true', 1, null, undefined])('a super user mark read as %j is not one', async (isSuperUser) => {
    as({ isSuperUser });
    expect((await give('coach')).status).toBe(403);
    expect(db.log).toEqual([]);
  });
  it('while viewing as somebody: 403', async () => {
    as({ viewingAsBy: 'x' });
    expect((await give('coach')).status).toBe(403);
  });
  it.each([{ is_super_user: false }, { is_super_user: null }, { is_super_user: 'true' }, { status: 'paused' }, { approved: false }])('the session says super user and the row says %j: 403', async (over) => {
    Object.assign(row(ME), over);
    expect(await give('coach')).toMatchObject({ status: 403, body: { code: 'owner_only' } });
    expect(writes()).toEqual([]);
  });
  it('the caller has no row, or it was not read: nothing changes', async () => {
    as({ athleteId: id(98) });
    expect((await give('coach')).status).toBe(403);
    as();
    fail = (q) => (q.table === 'athletes' ? { message: 'timeout' } : null);
    expect((await give('coach')).status).toBe(500);
    expect(writes()).toEqual([]);
  });
});

describe('the switch', () => {
  it('off by default, admin-only, not named to members; a row for one person is not enough; not read = 503', async () => {
    expect(FEATURES.super_user_all_roles.defaultEnabled).toBe(false);
    expect(isAdminOnlyFeature('super_user_all_roles')).toBe(true);
    expect(SERVER_READ_FEATURES).toContain('super_user_all_roles');
    db.tables.feature_enablements = [{ ...OTHERS, scope_type: 'athlete', scope_id: ME }];
    expect((await give('coach')).status).toBe(404);
    fail = (q) => (q.table === 'feature_enablements' ? { message: 'timeout' } : null);
    expect((await give('coach')).status).toBe(503);
    expect(writes()).toEqual([]);
  });
  it('admin still waits for its own switch', async () => {
    expect(await give('admin')).toMatchObject({ status: 404, body: { code: 'feature_off' } });
    db.tables.feature_enablements = [ADMIN_SWITCH, OTHERS];
    expect((await give('admin')).status).toBe(200);
    expect(lines()).toEqual([['role:admin', 'athlete', MEMBER, false, true, ME, null]]);
  });
  it.each(['super_user', 'approver', 'runner', 'viewer', '', null, ['coach']])('%j is not a role that is given', async (role) => {
    expect(await post({ athleteId: MEMBER, action: 'grant', confirmName: 'Member One', role })).toMatchObject({ status: 400, body: { code: 'bad_request' } });
    expect(writes()).toEqual([]);
  });
});

describe('giving and taking', () => {
  it.each(OTHER)('%s: on and off again, a line written first each time, and nobody is told', async (role) => {
    expect(await give(role)).toMatchObject({ status: 200, body: { changed: true, roles: [role] } });
    expect(await take(role)).toMatchObject({ status: 200, body: { changed: true, roles: [] } });
    expect(row(MEMBER)).toMatchObject({ role: 'runner', extra_roles: [], is_super_user: false });
    expect(lines()).toEqual([[`role:${role}`, 'athlete', MEMBER, false, true, ME, null], [`role:${role}`, 'athlete', MEMBER, true, false, ME, null]]);
    expect(writes().map((w) => w.table)).toEqual(['feature_enablement_audit', 'athletes', 'feature_enablement_audit', 'athletes']);
    expect(told).not.toHaveBeenCalled();
    expect(isFeatureKey(`role:${role}`)).toBe(false);
  });
  it('only that role changes: the others stay, admin too', async () => {
    expect(await take('coach', ADMIN2, 'Admin Two')).toMatchObject({ status: 200, body: { roles: ['admin'] } });
    expect(await give('academy_manager', ADMIN2, 'Admin Two')).toMatchObject({ status: 200, body: { roles: ['academy_manager', 'admin'] } });
    expect(row(ADMIN2)).toMatchObject({ role: 'admin', extra_roles: ['academy_manager'] });
  });
  it('held already, or not held: nothing is written', async () => {
    expect(await give('coach', ADMIN2, 'Admin Two')).toMatchObject({ status: 200, body: { changed: false } });
    expect(await take('coach')).toMatchObject({ status: 200, body: { changed: false } });
    expect(writes()).toEqual([]);
  });
  it.each([{ status: 'invited' }, { status: 'removed' }, { approved: false }, { is_test_account: true }])('not given to %o', async (over) => {
    Object.assign(row(MEMBER), over);
    expect(await give('coach')).toMatchObject({ status: 409, body: { code: 'not_active' } });
    expect(writes()).toEqual([]);
  });
  it.each(['removed', 'paused'])('%s between the read and the save: not given, and a second line says so', async (status) => {
    db.tables.feature_enablements = [ADMIN_SWITCH, OTHERS];
    for (const role of [...OTHER, 'admin']) {
      Object.assign(row(MEMBER), { status: 'active' }); db.tables.feature_enablement_audit = [];
      fail = (q) => { if (q.table === 'feature_enablement_audit') row(MEMBER).status = status; return null; };
      expect(await give(role)).toMatchObject({ status: 409, body: { code: 'not_active' } });
      expect(row(MEMBER)).toMatchObject({ role: 'runner', extra_roles: [], status });
      expect(lines().map((l) => [l[3], l[4]])).toEqual([[false, true], [true, false]]);
    }
  });
  it.each(['removed', 'paused', 'invited'])('taken from somebody who is %s', async (status) => {
    Object.assign(row(MEMBER), { role: 'coach', status });
    expect(await take('coach')).toMatchObject({ status: 200, body: { changed: true, roles: [] } });
    expect(row(MEMBER)).toMatchObject({ role: 'runner', status });
  });
  it.each([
    ['a trainee of today', { is_academy: true }, 'academy_user'], ['a trainee in the core squad', { is_academy: true, is_core_runner: true }, 'academy_user'],
    ['the core squad', { is_core_runner: true }, 'core_runner'], ['a runner', {}, 'runner'],
  ])('%s who loses the last role is that again, as by the coaches route', async (_who, over, back) => {
    Object.assign(row(MEMBER), { ...over, role: 'academy_coach' });
    expect((await take('academy_coach')).status).toBe(200);
    expect(row(MEMBER)).toMatchObject({ role: back, extra_roles: [] });
    Object.assign(row(MEMBER), { role: 'academy_coach' });
    expect((await coaches.PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify({ athleteId: MEMBER, coach: false }) }))).status).toBe(200);
    expect(row(MEMBER)).toMatchObject({ role: back, extra_roles: [] });
  });
  it('a trainee who still holds another role keeps it as the main one', async () => {
    Object.assign(row(MEMBER), { is_academy: true, role: 'coach', extra_roles: ['academy_coach'] });
    expect((await take('coach')).status).toBe(200);
    expect(row(MEMBER)).toMatchObject({ role: 'academy_coach', extra_roles: [] });
  });
  it('another name: nothing changes', async () => {
    expect(await give('coach', MEMBER, 'Admin One')).toMatchObject({ status: 409, body: { code: 'name_mismatch' } });
    expect(writes()).toEqual([]);
  });
  it('the only role they coach with: first the trainees', async () => {
    db.tables.academy_trainee_coaches = [{ athlete_id: TRAINEE, coach_id: MEMBER }];
    for (const role of ['academy_coach', 'academy_manager']) {
      Object.assign(row(MEMBER), { role: role === 'academy_coach' ? role : 'runner', extra_roles: role === 'academy_coach' ? [] : [role] });
      expect(await take(role)).toMatchObject({ status: 409, body: { code: 'has_trainees', trainees: 1 } });
    }
    expect(writes()).toEqual([]);
    row(MEMBER).extra_roles = ['academy_coach', 'academy_manager'];
    expect((await take('academy_manager')).status).toBe(200);
  });
  it('not recorded: not changed', async () => {
    fail = (q) => (q.table === 'feature_enablement_audit' ? { message: 'timeout' } : null);
    expect(await give('coach')).toMatchObject({ status: 503, body: { code: 'not_recorded' } });
    expect(row(MEMBER).role).toBe('runner');
  });
  it('the roles changed between the read and the save: theirs stay, and a second line says so', async () => {
    fail = (q) => { if (q.table === 'feature_enablement_audit') row(MEMBER).role = 'coach'; return null; };
    expect(await give('academy_coach')).toMatchObject({ status: 409, body: { code: 'roles_changed', roles: ['coach'] } });
    expect(row(MEMBER).role).toBe('coach');
    expect(lines().map((l) => [l[3], l[4]])).toEqual([[false, true], [true, false]]);
  });
});

describe('never', () => {
  beforeEach(() => { db.tables.feature_enablements = [ADMIN_SWITCH, OTHERS]; });
  it.each([...OTHER, 'admin'])('%s for oneself, given or taken, also by a second row at the same address', async (role) => {
    expect(await give(role, ME, 'Super One')).toMatchObject({ status: 400, body: { code: 'yourself' } });
    Object.assign(row(ME), { role: 'admin', extra_roles: ['coach', 'academy_coach', 'academy_manager'] });
    expect(await take(role, ME, 'Super One')).toMatchObject({ status: 400, body: { code: 'yourself' } });
    row(MEMBER).email = String(row(ME).email).toUpperCase();
    expect(await give(role)).toMatchObject({ status: 400, body: { code: 'yourself' } });
    expect(writes()).toEqual([]);
  });
  it.each([...OTHER, 'admin'])('%s from the last super user', async (role) => {
    // The caller is the owner by address, on a row that cannot sign in today: the other one is the last who can.
    Object.assign(row(ME), { email: SUPER_USER_EMAIL, status: 'paused' });
    as({ email: SUPER_USER_EMAIL });
    Object.assign(row(MEMBER), { is_super_user: true, role: 'admin', extra_roles: ['coach', 'academy_coach', 'academy_manager'] });
    expect(await take(role)).toMatchObject({ status: 400, body: { code: 'last_super_user' } });
    expect(writes()).toEqual([]);
    row(ME).status = 'active';
    expect((await take(role)).status).toBe(200);
    expect(row(MEMBER).is_super_user).toBe(true);
  });
  it.each([SUPER_USER_EMAIL, PROTECTED_EMAILS[0]])('from an account whose rights are in the code', async (email) => {
    Object.assign(row(ADMIN2), { email });
    expect(await take('coach', ADMIN2, 'Admin Two')).toMatchObject({ status: 403, body: { code: 'protected' } });
    expect(writes()).toEqual([]);
  });
  it.each([
    { role: null }, { role: undefined }, { role: '' }, { role: 'odd' }, { role: 'academy_manager' }, { extra_roles: undefined }, { extra_roles: null }, { extra_roles: 'coach' }, { extra_roles: ['odd'] },
    { extra_roles: [null] }, { is_super_user: null }, { is_super_user: undefined },
  ])('on a row that was read as %o', async (over) => {
    Object.assign(row(MEMBER), over);
    for (const role of [...OTHER, 'admin']) {
      expect(await give(role)).toMatchObject({ status: 409, body: { code: 'roles_unclear' } });
      expect(await take(role)).toMatchObject({ status: 409, body: { code: 'roles_unclear' } });
    }
    expect(writes()).toEqual([]);
  });
});
