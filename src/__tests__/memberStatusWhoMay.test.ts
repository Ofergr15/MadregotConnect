// Who may change the status of whom: PUT /api/athletes, the entry queue and the role route. FIXTURE rows only, nothing is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID, SUPER_USER_EMAIL } from '@/lib/constants';

const db = createMemoryDb({ schema: {
  academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
  athletes: ['id', 'coach_id', 'group_id', 'status', 'is_academy', 'name', 'email', 'approved', 'role', 'extra_roles', 'is_super_user', 'removed_at', 'created_at', 'last_seen_at', 'pending_group_id', 'pending_group_from', 'academy_coach_id'],
  app_settings: ['key', 'value', 'updated_at'],
} });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
let user: Record<string, unknown>;
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: user }), requireStaffCaller: async () => ({ denied: null, caller: user }),
}));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<object>()), canGrantAdmin: (e?: string | null) => e === 'granter@example.test' }));
vi.mock('@/lib/plans/easy-week-end', () => ({ easyWeekEnds: async () => async () => {} }));
vi.mock('@/lib/academy/release-trainees', () => ({ releaseTrainees: async () => ({ released: 0, orphaned: 0, kept: [] }), releaseBeforeLeaving: async () => null }));
vi.mock('@/lib/lifecycle/events', () => ({ endLeaveOnRecord: async () => {} }));
vi.mock('@/lib/stream/end-chat', () => ({ endChatSession: async () => {} }));
vi.mock('@/lib/follows/club-sync', () => ({ syncClubFollows: async () => {} }));
vi.mock('@/lib/strava/whose', () => ({ stravaToCheck: async () => false }));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<object>()), readMaintenance: async () => ({ on: false, allow: [] }), clearMaintenanceCache: () => {} }));

const { PUT } = await import('@/app/api/athletes/route');
const queue = await import('@/app/api/admin/entry-queue/remove/route');
const users = await import('@/app/api/admin/users/route');

const as = (role: string, over: Record<string, unknown> = {}) => {
  user = { athleteId: `me-${role}`, email: `me-${role}@example.test`, role, roles: [role], isStaff: true, isSuperUser: false, canApprove: false, ...over };
};
const superUser = (athleteId = 'me-super') => as('runner', { athleteId, isSuperUser: true });
const req = (body: unknown) => new Request('http://x/api', { method: 'PUT', body: JSON.stringify(body) });
const answer = async (r: Response) => ({ status: r.status, code: ((await r.json()) as { code?: string }).code });
const put = async (id: string, status: string) => answer(await PUT(req({ id, status })));
const inQueue = async (athleteId: string, action: string) => answer(await queue.POST(req({ athleteId, action })));
const setRole = async (email: string, role: string) => answer(await users.PUT(req({ email, role })));
const row = (id: string) => db.tables.athletes.find((r) => r.id === id)!;
const person = (id: string, over: Record<string, unknown> = {}) => ({
  id, coach_id: COACH_ID, name: id, email: `${id}@example.test`, role: 'runner', extra_roles: [], is_super_user: false, status: 'active', approved: true, is_academy: false, removed_at: null, ...over,
});
const RUNS_CLUB: Array<[string, Record<string, unknown>]> = [
  ['admin', { role: 'admin' }], ['admin beside another role', { role: 'coach', extra_roles: ['admin'] }], ['super user', { is_super_user: true }],
  ['the owner\'s address', { email: SUPER_USER_EMAIL }],
];

beforeEach(() => {
  db.log.length = 0;
  db.tables.app_settings = [];
  db.tables.athletes = [
    person('member'), person('coach', { role: 'coach' }), person('target'),
    person('admin-b', { role: 'admin' }), person('super-b', { is_super_user: true }),
  ];
});

describe('an ordinary member: as before', () => {
  it.each(['coach', 'academy_coach', 'academy_manager', 'admin'])('%s pauses, marks, brings back and takes out', async (role) => {
    as(role);
    for (const status of ['paused', 'active', 'disconnected', 'active', 'removed', 'active']) {
      expect(await put('member', status)).toEqual({ status: 200, code: undefined });
      expect(row('member').status).toBe(status);
    }
    expect((await put('coach', 'paused')).status, 'a coach of the club').toBe(200);
  });
  it('an admin takes out and brings back in the queue; a coach still may not', async () => {
    as('coach');
    expect((await inQueue('member', 'remove')).status).toBe(403);
    as('admin');
    expect((await inQueue('member', 'remove')).status).toBe(200);
    expect(row('member').status).toBe('removed');
    expect((await inQueue('member', 'restore')).status).toBe(200);
    expect(row('member').status).toBe('active');
  });
});

describe.each(RUNS_CLUB)('a row that runs the club: %s', (_n, over) => {
  beforeEach(() => { Object.assign(row('target'), over); });

  it.each(['coach', 'academy_coach', 'academy_manager', 'admin'])('%s: refused, nothing written', async (role) => {
    as(role);
    for (const was of ['active', 'paused', 'removed']) {
      row('target').status = was;
      for (const status of ['paused', 'inactive', 'disconnected', 'removed', 'active']) expect(await put('target', status)).toEqual({ status: 403, code: 'protected' });
    }
    expect(db.log.filter((l) => l.op === 'update')).toEqual([]);
  });
  it('the pack is not a status: a coach changes it as before', async () => {
    as('coach');
    expect((await PUT(req({ id: 'target', pendingGroupId: null }))).status).toBe(200);
  });
  it('the entry queue: out for nobody, back only by a super user', async () => {
    as('admin');
    expect((await inQueue('target', 'remove')).status).toBe(400);
    row('target').status = 'removed';
    expect(await inQueue('target', 'restore')).toEqual({ status: 403, code: 'protected' });
    superUser();
    expect((await inQueue('target', 'restore')).status).toBe(200);
    expect((await inQueue('target', 'remove')).status).toBe(400);
    expect(row('target').status).toBe('active');
  });
  it('a super user: out of the club only after the role is off', async () => {
    superUser();
    expect(await put('target', 'removed')).toEqual({ status: 403, code: 'role_first' });
    expect(row('target').status).toBe('active');
  });
});

describe('a super user', () => {
  beforeEach(() => superUser());
  it('pauses an admin and brings them back, while another admin is there', async () => {
    row('target').role = 'admin';
    expect((await put('target', 'paused')).status).toBe(200);
    expect((await put('target', 'active')).status).toBe(200);
  });
  it('not the last admin, not the last super user', async () => {
    expect(await put('admin-b', 'paused')).toEqual({ status: 400, code: 'last_admin' });
    expect(await put('super-b', 'paused')).toEqual({ status: 400, code: 'last_super_user' });
    expect([row('admin-b').status, row('super-b').status]).toEqual(['active', 'active']);
  });
  it('one who is paused or was not approved is not "another"', async () => {
    Object.assign(row('target'), { is_super_user: true, status: 'paused' });
    expect((await put('super-b', 'paused')).code).toBe('last_super_user');
    Object.assign(row('target'), { status: 'active', approved: false });
    expect((await put('super-b', 'paused')).code).toBe('last_super_user');
    row('target').approved = true;
    expect((await put('super-b', 'paused')).status).toBe(200);
  });
  it('not themselves, and never the owner; but one\'s own row comes back', async () => {
    db.tables.athletes.push(person('owner', { email: SUPER_USER_EMAIL }));
    expect(await put('owner', 'paused')).toEqual({ status: 403, code: 'protected' });
    superUser('super-b');
    Object.assign(row('target'), { is_super_user: true });
    expect(await put('super-b', 'paused')).toEqual({ status: 403, code: 'yourself' });
    row('super-b').status = 'removed';
    expect((await put('super-b', 'active')).status).toBe(200);
  });
  it.each([['admins', { role: 'admin' }, 'admin-b', 'last_admin'], ['super users', { is_super_user: true }, 'super-b', 'last_super_user']])('two %s paused at one moment: one of them stays', async (_n, over, other, code) => {
    Object.assign(row('target'), over);
    const answers = await Promise.all([put('target', 'paused'), put(other as string, 'paused')]);
    expect(answers.map((a) => a.code)).toContain(code);
    expect([row('target').status, row(other as string).status]).toContain('active');
  });
});

it.each([['PUT /api/athletes', () => put('target', 'paused')], ['the entry queue', () => inQueue('target', 'remove')]])('%s: made an admin between the read and the write, they stay', async (_n, go) => {
  as('admin');
  const from = db.client.from.bind(db.client);
  const spy = vi.spyOn(db.client, 'from').mockImplementation(((t: string) => {
    const q = from(t);
    const update = q.update.bind(q);
    q.update = (values: object) => { Object.assign(row('target'), { role: 'admin' }); return update(values); };
    return q;
  }) as never);
  try {
    expect((await go()).status).toBeGreaterThanOrEqual(400);
    expect(row('target')).toMatchObject({ role: 'admin', status: 'active', removed_at: null });
  } finally { spy.mockRestore(); }
});

describe('PUT /api/admin/users and an admin beside another role', () => {
  beforeEach(() => { Object.assign(row('target'), { role: 'coach', extra_roles: ['academy_manager', 'admin'] }); });
  it('an admin: refused, as for an admin by the role', async () => {
    as('admin');
    expect((await setRole('target@example.test', 'runner')).status).toBe(403);
    expect(row('target')).toMatchObject({ role: 'coach', extra_roles: ['academy_manager', 'admin'] });
  });
  it('who may take admin takes both, and as a runner no staff role is left; it is written down', async () => {
    as('admin', { email: 'granter@example.test' });
    expect((await setRole('target@example.test', 'runner')).status).toBe(200);
    expect(row('target')).toMatchObject({ role: 'runner', extra_roles: [] });
    const log = JSON.parse(db.tables.app_settings.find((r) => r.key === 'access_log')!.value as string);
    expect(log[0]).toMatchObject({ by: 'me-admin', athleteId: 'target', what: expect.stringContaining('− מנהל') });
  });
  it('not when nobody else is admin, and not from oneself', async () => {
    as('admin', { email: 'granter@example.test' });
    row('admin-b').status = 'paused';
    expect((await setRole('target@example.test', 'runner')).code).toBe('last_admin');
    row('admin-b').status = 'active';
    as('coach', { athleteId: 'target', roles: ['coach', 'admin'], email: 'granter@example.test' });
    expect((await setRole('target@example.test', 'runner')).status).toBe(400);
    expect(row('target').extra_roles).toContain('admin');
  });
  it('an ordinary role change by an admin works as before, and is written down', async () => {
    as('admin');
    expect((await setRole('member@example.test', 'coach')).status).toBe(200);
    expect(JSON.parse(db.tables.app_settings[0].value as string)).toHaveLength(1);
  });
});

describe('PUT /api/admin/users: the role goes back only while the row holds everything the save wrote', () => {
  /** Nobody else is admin right after the save; `also` happens to the row at the same moment. */
  const lastAfterTheSave = (also: Record<string, unknown>) => {
    const from = db.client.from.bind(db.client);
    let saved = false;
    return vi.spyOn(db.client, 'from').mockImplementation(((t: string) => {
      const q = from(t);
      if (t === 'athletes' && saved) { Object.assign(row('admin-b'), { status: 'paused' }); Object.assign(row('target'), also); also = {}; }
      const update = q.update.bind(q);
      q.update = (values: object) => { saved = true; return update(values); };
      return q;
    }) as never);
  };
  beforeEach(() => { as('admin', { email: 'granter@example.test' }); Object.assign(row('target'), { role: 'coach', extra_roles: ['academy_manager', 'admin'] }); vi.spyOn(console, 'error').mockImplementation(() => {}); });
  it('nothing else changed: back as it was', async () => {
    const spy = lastAfterTheSave({});
    try { expect(await setRole('target@example.test', 'runner')).toEqual({ status: 400, code: 'last_admin' }); } finally { spy.mockRestore(); }
    expect(row('target')).toMatchObject({ role: 'coach', extra_roles: ['academy_manager', 'admin'] });
  });
  it('the other roles were changed since: that change stays, and the answer is not "saved"', async () => {
    const spy = lastAfterTheSave({ extra_roles: ['academy_coach'] });
    try { expect((await setRole('target@example.test', 'runner')).status).toBe(500); } finally { spy.mockRestore(); }
    expect(row('target')).toMatchObject({ role: 'runner', extra_roles: ['academy_coach'] });
  });
});

it('why the last one stays is said in Hebrew and in English', async () => {
  superUser();
  for (const id of ['admin-b', 'super-b']) {
    const said = (await (await PUT(req({ id, status: 'paused' }))).json()) as { error: string; messageEn: string };
    expect(said.error).toMatch(/^[א-ת ,.]+$/);
    expect(said.messageEn).toMatch(/^[A-Z][A-Za-z ,.]+$/);
  }
});
