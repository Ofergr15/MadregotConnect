import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { ROLES } from './helpers/roleGateMatrix';
import { mayToggle } from '@/lib/features/flags';
import type { OrgOverview } from '@/lib/access/org-overview';

/**
 * GET /api/org/overview (item 170): who coaches whom and who leads each pack, for admins and academy managers, off by default.
 * Nothing in it that the role does not read today, and a part that was not read is null. The real route on the memory database.
 */
const h = vi.hoisted(() => ({ user: null as unknown }));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth-session')>()),
  requireSession: async () => (h.user ? { ok: true, user: h.user } : { ok: false, status: 401, error: 'Missing bearer token' }),
}));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<typeof import('@/lib/maintenance')>()), readMaintenance: async () => ({ on: false, allow: [] }) }));
let db: ReturnType<typeof createMemoryDb>;
let broken: string[] = [];
let code = '57014';
let brokenFeature = '';
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const { COACH_ID } = await import('@/lib/constants');
const { GET } = await import('@/app/api/org/overview/route');

const FLAG = 'native_mgmt_org_overview';
const get = async () => { const r = await GET(new Request('http://x/api/org/overview')); return { status: r.status, body: await r.json(), cache: r.headers.get('cache-control') }; };
const read = async (): Promise<OrgOverview> => (await get()).body;
const row = (feature: string, enabled = true, scope_type = 'club', scope_id = '*') =>
  db.tables.feature_enablements.push({ feature, scope_type, scope_id, enabled, set_by: 'x', set_at: 'now' });
const ids = Object.fromEntries(['admin', 'manager', 'mentor', 'left', 'teen', 'both', 'online', 'packs', 'alone', 'orphan', 'lead', 'p1', 'p2'].map((k) => [k, uid()])) as Record<string, string>;
const manager = () => { h.user = { ...ROLES.admin, role: 'runner', roles: ['runner', 'academy_manager'], isSuperUser: false, athleteId: ids.manager }; };

beforeEach(() => {
  broken = []; brokenFeature = ''; code = '57014';
  h.user = { ...ROLES.admin, athleteId: ids.admin };
  db = createMemoryDb({
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      app_settings: ['key', 'value', 'updated_at'],
      athletes: ['id', 'coach_id', 'name', 'email', 'phone', 'role', 'extra_roles', 'status', 'approved', 'group_id', 'is_academy', 'academy_coach_id', 'academy_track',
        'is_youth', 'birth_date', 'availability', 'is_test_account', 'is_super_user', 'is_approver', 'is_story_editor'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      notification_routing: ['kind', 'role', 'enabled'],
      groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
      pack_leaders: ['pack_id', 'athlete_id'],
      u21_registrations: ['id', 'email'],
      coaches: ['id', 'name', 'email', 'role'],
    },
    fail: (q) => (broken.includes(q.table) || (brokenFeature && q.table === 'feature_enablements' && q.filters.join(' ').includes(brokenFeature)) ? { code, message: 'broken' } : null),
  });
  const add = (id: string, name: string, more: Record<string, unknown> = {}) => db.tables.athletes.push(
    { id, coach_id: COACH_ID, name, email: `${name}@example.com`, phone: '050-1234567', role: 'runner', extra_roles: [], status: 'active', approved: true, group_id: null, ...more });
  add(ids.admin, 'Admin', { role: 'admin' });
  add(ids.manager, 'Manager', { extra_roles: ['academy_manager'] });
  add(ids.mentor, 'Mentor', { role: 'academy_coach' });
  add(ids.left, 'Left', { role: 'academy_coach', status: 'removed' });
  add(ids.teen, 'Teen', { is_youth: true, is_academy: true, group_id: ids.p1 });
  add(ids.both, 'Both', { is_academy: true, academy_coach_id: ids.mentor, academy_track: 'frontal', group_id: ids.p1 });
  add(ids.online, 'Online', { is_academy: true, academy_coach_id: ids.mentor, academy_track: 'online' });
  add(ids.alone, 'Alone', { is_academy: true });
  add(ids.orphan, 'Orphan', { is_academy: true, academy_coach_id: ids.left });
  add(ids.lead, 'Lead', { group_id: ids.p1 });
  db.tables.academy_trainee_coaches.push({ athlete_id: ids.both, coach_id: ids.manager, since: '2026-01-01', created_at: '2026-01-01' });
  for (const [id, name] of [[ids.p1, 'Group 1'], [ids.p2, 'Group 2']]) db.tables.groups.push({ id, coach_id: COACH_ID, name, pace_profile: {}, created_at: '2026-01-01' });
  db.tables.pack_leaders.push({ pack_id: ids.p1, athlete_id: ids.lead });
  row(FLAG); row('pack_leader_status');
});

describe('the door', () => {
  it('admins, the super user and academy managers, and nobody else', async () => {
    for (const [name, user] of Object.entries(ROLES)) {
      const u = user as { role?: string | null; roles?: string[]; isSuperUser?: boolean };
      const may = !!u.isSuperUser || [u.role, ...(u.roles ?? [])].some((r) => r === 'admin' || r === 'academy_manager');
      h.user = { ...user, athleteId: ids.admin };
      expect([name, (await get()).status]).toEqual([name, may ? 200 : 403]);
    }
    manager();
    expect((await get()).status).toBe(200);
    h.user = null;
    expect((await get()).status).toBe(401);
  });

  it('off by default: 404, and nobody is read; only an admin turns it on', async () => {
    db.tables.feature_enablements.length = 0;
    const r = await get();
    expect([r.status, r.body.code]).toEqual([404, 'not_found']);
    expect(db.log.some((q) => ['pack_leaders', 'academy_trainee_coaches', 'groups'].includes(q.table))).toBe(false);
    const t = { scopeType: 'athlete' as const, scopeId: ids.mentor, athlete: { isAcademy: true, coachedByCaller: true }, feature: FLAG };
    expect(mayToggle({ athleteId: 'a', role: 'runner', roles: ['runner', 'academy_manager'], isSuperUser: false }, t)).toBe(false);
    expect(mayToggle({ athleteId: 'a', role: 'admin', isSuperUser: false }, t)).toBe(true);
  });

  it('only reads, is never kept, and asks nothing about rights, inquiries or alerts', async () => {
    expect((await get()).cache).toBe('private, no-store');
    expect(db.log.every((q) => q.op === 'select')).toBe(true);
    expect(db.log.some((q) => ['app_settings', 'notification_routing', 'coaches'].includes(q.table))).toBe(false);
  });
});

describe('what is in it', () => {
  it('who coaches whom, in both tracks, and who has no coach', async () => {
    const { coaching } = await read();
    expect(coaching!.coaches.map((c) => [c.name, c.trainees.map((t) => [t.name, t.track, t.also])])).toEqual([
      ['Mentor', [['Both', 'packs', ['Manager']], ['Online', 'online', []]]], ['Manager', [['Both', 'packs', ['Mentor']]]],
    ]);
    expect(coaching!.noCoach).toEqual([{ id: ids.alone, name: 'Alone', track: null }, { id: ids.orphan, name: 'Orphan', track: null }]);
    expect([coaching!.shared, coaching!.tracksRead]).toEqual([1, true]);
  });

  it('packs nobody leads come first', async () => {
    const { packs, closed } = await read();
    expect(packs!.packs.map((p) => [p.index, p.leaders, p.members])).toEqual([[2, [], 0], [1, ['Lead'], 2]]);
    expect(closed).toEqual([]);
  });

  it('nobody under 21, nobody who left, no role, mail or phone', async () => {
    manager();
    const text = JSON.stringify(await read());
    for (const word of ['Teen', ids.teen, 'Left', ids.left, '@', '050-', 'roles', 'people', 'inquiries']) expect(text).not.toContain(word);
  });
});

describe('only what the role reads today', () => {
  it('an academy manager gets the leaders, and not how many are in a pack', async () => {
    manager();
    const o = await read();
    expect(o.packs!.packs.map((p) => [p.leaders, p.members])).toEqual([[[], null], [['Lead'], null]]);
    expect(o.packs!.noPack).toBeNull();
    expect(o.coaching!.coaches[0].trainees).toHaveLength(2);
  });

  it('the leaders route is off: the packs are closed, which is not "not loaded"', async () => {
    db.tables.feature_enablements = db.tables.feature_enablements.filter((r) => r.feature === FLAG);
    const o = await read();
    expect([o.packs, o.closed]).toEqual([null, ['packs']]);
    expect(o.coaching).not.toBeNull();
  });

  it('the track is not open to the managers: no track is said, not "not chosen"', async () => {
    row('academy_track_choice', false);
    const o = await read();
    expect(o.coaching!.tracksRead).toBe(false);
    for (const t of [...o.coaching!.noCoach, ...o.coaching!.coaches.flatMap((c) => c.trainees)]) expect(t).not.toHaveProperty('track');
  });
});

describe('a part that was not read is null, never empty', () => {
  it('the pairs', async () => {
    broken = ['academy_trainee_coaches'];
    const o = await read();
    expect(o.coaching).toBeNull();
    expect(o.packs).not.toBeNull();
  });

  it('the leaders, also when the table is not there', async () => {
    for (const c of ['57014', '42P01']) {
      broken = ['pack_leaders']; code = c;
      const o = await read();
      expect([c, o.packs, o.closed]).toEqual([c, null, []]);
      expect(o.coaching).not.toBeNull();
    }
  });

  it('the switch of the leaders', async () => {
    brokenFeature = 'pack_leader_status';
    const o = await read();
    expect([o.packs, o.closed]).toEqual([null, []]);
  });

  it('the under-21 forms: no answer at all, as it is not known whom to leave out', async () => {
    broken = ['u21_registrations'];
    expect((await get()).status).toBe(500);
  });
});
