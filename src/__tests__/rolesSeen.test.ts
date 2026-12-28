// Two admins on one person: a save that names the roles it was chosen from (`seenRoles`) is refused when they are not
// the saved ones any more. Nothing is changed and nobody is told. Without the field, as always.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

const K = '11111111-1111-4111-8111-111111111111';
const T1 = '22222222-2222-4222-8222-222222222222'; // their trainee
let db: ReturnType<typeof createMemoryDb>;
let onQuery: (q: { table: string; op: string; payload: unknown }) => void = () => {};
let failing: (q: { op: string; columns?: string }) => boolean = () => false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { email: 'boss@x', isSuperUser: true, canApprove: true, isStaff: true, athleteId: 'boss', role: 'admin', roles: ['admin'] } }),
}));
const push = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiHeaders: async () => ({}) }));
vi.mock('@/lib/push', async (orig) => ({ ...(await orig<object>()), notifyAthlete: push }));
vi.mock('@/lib/notifications/staff', async (orig) => ({ ...(await orig<object>()), academyManagerIds: async () => ['boss'] }));

const person = () => db.tables.athletes.find((a) => a.id === K)!;
const pairs = () => db.tables.academy_trainee_coaches.length;
const save = async (body: object) => {
  const { PUT } = await import('@/app/api/admin/roles/route');
  const res = await PUT(new Request('http://x/api/admin/roles', { method: 'PUT', body: JSON.stringify({ athleteId: K, ...body }) }));
  return { status: res.status, body: await res.json() };
};

beforeEach(() => {
  vi.stubEnv('STREAM_API_KEY', '');
  push.mockClear(); onQuery = () => {}; failing = () => false;
  db = createMemoryDb({ fail: (q) => { onQuery(q as never); return failing(q) ? { message: 'timeout' } : null; }, schema: {
    athletes: ['id', 'coach_id', 'name', 'status', 'approved', 'role', 'extra_roles', 'is_academy', 'is_core_runner', 'is_story_editor', 'academy_coach_id'],
    academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
    academy_coach_history: ['id', 'athlete_id', 'coach_id', 'started_on', 'ended_on', 'reason'],
  } });
  db.tables.athletes.push(
    { id: K, coach_id: COACH_ID, name: 'Coach', status: 'active', role: 'academy_coach', extra_roles: [], is_academy: false, is_core_runner: false, is_story_editor: false, academy_coach_id: null },
    { id: T1, coach_id: COACH_ID, name: 'Dana', status: 'active', role: 'runner', extra_roles: [], is_academy: true, academy_coach_id: K },
  );
  db.tables.academy_trainee_coaches.push({ athlete_id: T1, coach_id: K });
});

describe('the roles changed since the admin saw them', () => {
  it('nothing is changed, nobody is told, and the answer holds the current roles', async () => {
    // The list was read before somebody made them an academy coach: this save would take that away.
    const r = await save({ roles: ['coach'], seenRoles: [] });
    expect(r).toEqual({ status: 409, body: { error: 'roles_changed', code: 'roles_changed', roles: ['academy_coach'] } });
    expect(person()).toMatchObject({ role: 'academy_coach', extra_roles: [] });
    expect(pairs()).toBe(1);
    expect(push).not.toHaveBeenCalled();
  });

  it('a role that was taken away meanwhile counts too', async () => {
    expect((await save({ roles: ['coach', 'academy_coach', 'academy_manager'], seenRoles: ['academy_coach', 'academy_manager'] })).status).toBe(409);
  });

  it('also when the other save lands between the check and the write', async () => {
    onQuery = (q) => {
      if (q.table !== 'athletes' || q.op !== 'update') return;
      onQuery = () => {};
      Object.assign(person(), { extra_roles: ['academy_manager'] });
    };
    const r = await save({ roles: ['coach'], seenRoles: ['academy_coach'] });
    expect(r).toMatchObject({ status: 409, body: { code: 'roles_changed', roles: ['academy_coach', 'academy_manager'] } });
    expect(person()).toMatchObject({ role: 'academy_coach', extra_roles: ['academy_manager'] });
    expect(pairs()).toBe(1);
    expect(push).not.toHaveBeenCalled();
  });
});

describe('the last admin', () => {
  it('stays when two are taken off at one moment, and nobody they coach is released', async () => {
    Object.assign(person(), { role: 'admin', extra_roles: ['academy_coach'] });
    db.tables.athletes.push({ ...person(), id: 'second', extra_roles: [] });
    const both = await Promise.all([save({ roles: [] }), save({ athleteId: 'second', roles: [] })]);
    expect(both.map((r) => r.body.code)).toContain('last_admin');
    const admins = db.tables.athletes.filter((a) => a.role === 'admin' || a.extra_roles.includes('admin'));
    expect(admins.length).toBeGreaterThan(0);
    if (admins.some((a) => a.id === K)) expect(pairs()).toBe(1);
  });
  it.each(['there is none', 'the admins were not read'])('%s after the save, and the role can not go back: said, with the trainees nobody was released from', async (why) => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    Object.assign(person(), { role: 'admin', extra_roles: ['academy_coach'] });
    const second = { ...person(), id: 'second', extra_roles: [] };
    db.tables.athletes.push(second);
    let updates = 0;
    failing = (q) => {
      if (q.op === 'update') { updates += 1; if (why === 'there is none') db.tables.athletes.find((a) => a.id === 'second')!.status = 'paused'; return updates > 1; }
      return why !== 'there is none' && updates > 0 && q.op === 'select' && q.columns === 'id, status, approved';
    };
    const r = await save({ roles: [] });
    expect(r).toEqual({ status: 500, body: { error: 'Failed to update roles', notPutBack: true, roleRemoved: true, notReleased: ['Dana'] } });
    expect(updates).toBe(3); // the save, and two tries to put it back
    expect(pairs()).toBe(1);
    quiet.mockRestore();
  });
  it('stays one, and is taken off once there is another', async () => {
    Object.assign(person(), { role: 'admin' });
    expect(await save({ roles: ['coach'], academy: false })).toMatchObject({ status: 400, body: { code: 'last_admin' } });
    expect(person()).toMatchObject({ role: 'admin', extra_roles: [] });
    Object.assign(db.tables.athletes.find((a) => a.id === T1)!, { role: 'coach', extra_roles: ['admin'], status: 'paused' });
    expect(await save({ roles: ['coach'], academy: false })).toMatchObject({ status: 400, body: { code: 'last_admin' } });
    expect(person()).toMatchObject({ role: 'admin', extra_roles: [] });
    Object.assign(db.tables.athletes.find((a) => a.id === T1)!, { status: 'active' });
    expect((await save({ roles: ['coach', 'academy_coach'] })).status).toBe(200);
    expect(person().role).not.toBe('admin');
  });
});

it('the web says why the last admin stays', async () => {
  const { saveFlags } = await import('@/components/access/PeopleTab');
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'The last admin cannot be removed.', code: 'last_admin' }), { status: 400 }));
  const f = { roles: [], academy: false, storyEditor: false, coreRunner: false, clubManager: false };
  const said = await saveFlags(K, f, ((key: string) => key) as never, { ...f, roles: ['admin'] });
  vi.unstubAllGlobals();
  expect(said).toBe('errLastAdmin');
});

describe('saved as always', () => {
  it('when they are what was seen, in any order', async () => {
    Object.assign(person(), { role: 'coach', extra_roles: ['academy_coach'] });
    expect((await save({ roles: ['coach', 'academy_coach', 'academy_manager'], seenRoles: ['academy_coach', 'coach'] })).status).toBe(200);
    expect(person()).toMatchObject({ role: 'coach', extra_roles: ['academy_coach', 'academy_manager'] });
  });

  it('an empty list means that they had no role', async () => {
    Object.assign(person(), { role: 'runner' });
    expect((await save({ roles: ['coach'], seenRoles: [] })).status).toBe(200);
    expect(person().role).toBe('coach');
  });

  it('a switch that was not sent stays as it is: academy, sharing, the numbers page', async () => {
    Object.assign(person(), { is_academy: true, is_story_editor: true });
    const wrote: string[] = [];
    onQuery = (q) => { if (q.op !== 'select') wrote.push(`${q.table} ${JSON.stringify(q.payload)}`); };
    expect((await save({ roles: ['academy_coach', 'coach'], seenRoles: ['academy_coach'], coreRunner: false })).status).toBe(200);
    expect(person()).toMatchObject({ is_academy: true, is_story_editor: true });
    expect(wrote.filter((w) => /is_academy|is_story_editor|club_managers/.test(w))).toEqual([]);
  });

  it('without the field: the last save wins, as before', async () => {
    expect((await save({ roles: ['coach'] })).status).toBe(200);
    expect(person().role).toBe('coach');
  });
});

it.each([['a word', 'coach'], ['an unknown role', ['captain']], ['null', null]])('a field that is not a list of roles is refused: %s', async (_n, seenRoles) => {
  expect((await save({ roles: ['coach'], seenRoles })).status).toBe(400);
  expect(person().role).toBe('academy_coach');
});
