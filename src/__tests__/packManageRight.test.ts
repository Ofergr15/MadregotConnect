import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/**
 * Items 160 and 168: who may manage the club's packs. The real routes on an in-memory club, by role, with `pack_manage_right` (off by default)
 * and `academy_manages_club_packs` (on by default) off and on. The first block runs unchanged on the commit before this change.
 */

type Row = Record<string, any>;
vi.setConfig({ testTimeout: 30_000 });
let db: ReturnType<typeof createMemoryDb>;
const h = vi.hoisted(() => ({ user: {} as Record<string, any>, broken: '' as string, onPreview: null as null | (() => void), onQuery: null as null | ((q: Record<string, any>) => boolean | void), onMove: null as null | (() => void) }));

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: h.user }) }));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<object>()), readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/follows/club-sync', () => ({ syncClubFollows: async () => {} }));
vi.mock('@/lib/stream/end-chat', () => ({ endChatSession: async () => {} }));
vi.mock('@/lib/plans/easy-week-end', () => ({ easyWeekEnds: async () => async () => {} }));
vi.mock('@/lib/academy/membership-server', () => ({ applyAcademyMembership: async () => null }));
vi.mock('@/lib/academy/release-trainees', () => ({ releaseBeforeLeaving: async () => null }));
vi.mock('@/lib/lifecycle/events', () => ({ endLeaveOnRecord: async () => {} }));
vi.mock('@/lib/groups/pack-move', async (orig) => ({ ...(await orig<object>()), afterPackMove: async () => {}, hearsLeftPack: async () => false, previewWatchEffect: async () => { h.onPreview?.(); return null; } }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [G1, G2, G3, OTHER] = [901, 902, 903, 904].map(id);
const [MEMBER, TRAINEE, YOUNG, MARKED, U21, WAITS, APPLICANT, GONE, LOOSE, ELSEWHERE] = Array.from({ length: 10 }, (_, i) => id(i + 1));
const ME = id(50);

const who = (...roles: string[]) => ({ athleteId: ME, email: 'me@example.test', role: roles[0], roles, isStaff: true, isSuperUser: false, canApprove: false });
const ROLES: Record<string, Row> = {
  admin: who('admin'), 'club coach': who('coach'), 'academy manager': who('runner', 'academy_manager'), 'academy coach': who('academy_coach'),
  'manager and club coach': who('coach', 'academy_manager'), owner: { ...who('runner'), isSuperUser: true },
  runner: { ...who('runner'), isStaff: false },
};
const ALL = ['admin', 'club coach', 'manager and club coach', 'owner'];
const ACADEMY = ['academy manager', 'academy coach'];
const as = (role: string, more: Row = {}) => { h.user = { ...ROLES[role], ...more }; };
const turn = (feature: string, scope: Row = { scope_type: 'club', scope_id: '*' }, enabled = true) => {
  const rows = db.tables.feature_enablements;
  const had = rows.find((r) => r.feature === feature && r.scope_type === scope.scope_type && r.scope_id === scope.scope_id);
  if (had) had.enabled = enabled; else rows.push({ feature, enabled, ...scope });
};
const close = (feature: string) => turn(feature, undefined, false);

beforeEach(async () => {
  Object.assign(h, { broken: '', onPreview: null, onQuery: null, onMove: null });
  vi.resetModules();
  db = createMemoryDb({
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
      athletes: ['id', 'coach_id', 'name', 'email', 'phone', 'group_id', 'status', 'approved', 'is_academy', 'pending_group_id', 'pending_group_from', 'role', 'extra_roles', 'is_super_user',
        'is_youth', 'is_test_account', 'birth_date', 'onboarding_status', 'removed_at', 'created_at', 'garmin_auth', 'strava_auth', 'has_garmin', 'has_strava', 'strava_athlete_id', 'data_source', 'avatar_url', 'invite_token', 'academy_coach_id', 'week_start_day'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      signup_requests: ['id', 'email', 'status', 'athlete_id'],
      group_change_requests: ['id', 'athlete_id', 'from_group_id', 'to_group_id', 'note', 'status', 'created_at', 'decided_at', 'decided_by'],
      athlete_pack_history: ['athlete_id', 'group_id', 'from_date', 'created_at'],
      app_settings: ['key', 'value'],
      coaches: ['id', 'email'],
      athlete_group_moves: ['id', 'athlete_id', 'from_group_id', 'to_group_id', 'from_date', 'moved_by_athlete_id', 'moved_by_email', 'reason', 'cancelled_pending_group_id', 'created_at'],
    },
    defaults: { athletes: () => ({ id: uid() }), groups: () => ({ id: uid() }), athlete_group_moves: () => ({ id: uid() }) },
    unique: { athlete_group_moves: [['id']] },
    fail: (q) => (h.onQuery?.(q) || h.broken && (q.table === h.broken || (h.broken === 'ages' && q.columns === 'id, is_youth, role, extra_roles, birth_date')) ? { code: '57014', message: 'canceled' } : null),
  });
  const pack = (gid: string, name: string, n: number) => db.tables.groups.push({ id: gid, coach_id: COACH_ID, name, created_at: `2026-01-0${n}`, pace_profile: { offsetSeconds: n * 10, level: 'medium', marathonGoal: `SUB 2:${n}0` } });
  pack(G1, 'Group 1', 1); pack(G2, 'Group 2', 2); pack(G3, 'Group 3', 3); pack(OTHER, 'Trail', 4);
  packRow(OTHER).pace_profile = {}; // no goal: no pack of the club. With one it would be the fourth
  const person = (pid: string, o: Row = {}) => db.tables.athletes.push({
    id: pid, coach_id: COACH_ID, name: `p${Number(pid.slice(-3))}`, email: `${Number(pid.slice(-3))}@example.test`, phone: 'tel-1', status: 'active', approved: true, is_academy: false, group_id: G1,
    pending_group_id: null, pending_group_from: null, role: 'runner', extra_roles: [], birth_date: '1980-01-01', onboarding_status: null, is_youth: false, created_at: '2026-01-01', ...o,
  });
  person(MEMBER); person(TRAINEE, { is_academy: true }); person(YOUNG, { birth_date: '2010-01-01' }); person(MARKED, { is_youth: true, birth_date: null });
  person(U21, { role: 'u21', birth_date: null }); person(WAITS, { approved: false }); person(APPLICANT, { approved: false, onboarding_status: 'academy_pending' });
  person(GONE, { status: 'removed' }); person(LOOSE, { group_id: null, birth_date: null }); person(ELSEWHERE, { group_id: OTHER });
  person(ME, { group_id: G2, name: 'me', email: 'me@example.test' });
  // What the function of migration 326 does, as far as these tests look.
  db.client.rpc = async (_f: string, a: Row) => {
    if (h.broken === 'move') return { data: null, error: { code: 'PGRST202', message: 'no function' } };
    const now = h.onMove; h.onMove = null; now?.();
    const p = row(a.p_athlete_id); const from = p.group_id;
    if (from === a.p_to_group_id) return { data: { status: 'unchanged', from_group_id: from }, error: null };
    moves().push({ id: uid(), athlete_id: p.id, from_group_id: from, to_group_id: a.p_to_group_id, from_date: a.p_from_date, moved_by_athlete_id: a.p_by_athlete_id, moved_by_email: a.p_by_email, reason: a.p_reason, cancelled_pending_group_id: p.pending_group_id });
    const waited = p.pending_group_id;
    Object.assign(p, { group_id: a.p_to_group_id, pending_group_id: null, pending_group_from: null });
    return { data: { status: 'moved', cancelled_pending_group_id: waited, from_group_id: from, to_group_id: a.p_to_group_id, move_id: 'mv' }, error: null };
  };
});

const moves = () => db.tables.athlete_group_moves;
const row = (pid: string) => db.tables.athletes.find((r) => r.id === pid)!;
const packRow = (gid: string) => db.tables.groups.find((r) => r.id === gid)!;
const answer = async (res: Response) => ({ status: res.status, body: await res.json() as Row });
const ask = async (path: string, method: string, body?: unknown, q = '') => {
  const mod = await ({
    groups: () => import('@/app/api/groups/route'), athletes: () => import('@/app/api/athletes/route'), 'update-group': () => import('@/app/api/athletes/update-group/route'),
    'pack-move': () => import('@/app/api/admin/pack-move/route'), requests: () => import('@/app/api/admin/group-change-requests/route'), caps: () => import('@/app/api/me/capabilities/route'),
  } as Record<string, () => Promise<any>>)[path]();
  return answer(await mod[method](new Request(`http://x/api/${path}${q}`, { method, headers: { authorization: 'Bearer t' }, ...(body ? { body: JSON.stringify(body) } : {}) })));
};
const people = async () => answer(await (await import('@/app/api/admin/pack-people/route')).GET(new Request('http://x/api', { headers: { authorization: 'Bearer t' } })));
const put = (body: Row) => ask('athletes', 'PUT', body);

describe('both switches off', () => {
  beforeEach(() => { close('academy_manages_club_packs'); });
  const steps: Array<[string, string, string, unknown, string?]> = [
    ['new pack', 'groups', 'POST', { name: 'New', description: 'x' }], ['pack edit', 'groups', 'PUT', { id: G1, paceOffsetSeconds: 25, description: 'a line' }],
    ['pack name', 'groups', 'PUT', { id: G2, name: 'Group 2b' }], ['pack out', 'groups', 'DELETE', undefined, `?id=${OTHER}`], ['packs', 'groups', 'GET', undefined],
    ['move', 'athletes', 'PUT', { id: MEMBER, groupId: G2 }], ['out', 'athletes', 'PUT', { id: YOUNG, groupId: null }], ['saturday', 'athletes', 'PUT', { id: MEMBER, pendingGroupId: null }],
    ['pause', 'athletes', 'PUT', { id: MEMBER, status: 'paused' }], ['joins', 'athletes', 'PUT', { id: LOOSE, isAcademy: true }], ['own', 'athletes', 'PUT', { id: ME, groupId: G3 }],
    ['invite', 'athletes', 'POST', { name: 'N', email: 'n@example.test', groupId: G1 }], ['another\'s pack', 'update-group', 'POST', { email: '1@example.test', groupId: G3 }],
    ['move, one', 'pack-move', 'POST', { athleteId: MEMBER, toGroupId: G2, dryRun: true }], ['rights', 'caps', 'GET', undefined],
  ];
  it('every role is answered, and the rows are written, as before to the letter', async () => {
    const out: unknown[] = [];
    for (const role of Object.keys(ROLES)) {
      as(role);
      for (const [what, path, method, body, q] of steps) out.push([role, what, await ask(path, method, body, q)]);
      out.push(db.tables.groups, db.tables.athletes);
    }
    const text = JSON.stringify(out)
      .replace(/[0-9a-f]{32}/g, 'TOKEN').replace(/00000000-0000-4000-8000-[0-9a-f]{12}/g, (m) => (Number(m.slice(-3)) && [...Array(11).keys(), 50, 901, 902, 903, 904].some((n) => id(n) === m) ? m : 'NEW'))
      .replace(/20\d\d-\d\d-\d\dT[\d:.]+Z/g, 'NOW').replace(/"fromDate":"[^"]*"/g, '"fromDate":0');
    expect(text).not.toMatch(/packs_manage_required|"manage":"|academy_and_packs|a line/);
    expect(createHash('sha256').update(text).digest('hex')).toBe('b7a5df8ad034f04f68986549fc2e87f9b55f0219af09e9e8602915650658a96f');
  }, 60_000); // it loads every route: slow on a busy machine

  it('and so are an academy manager\'s other ways to a pack: the list, a request, a change for Saturday, out of every pack, an admin', async () => {
    as('academy manager');
    row(LOOSE).role = 'admin';
    db.tables.group_change_requests.push({ id: 'r1', athlete_id: MEMBER, from_group_id: G1, to_group_id: G2, status: 'pending' });
    const out: unknown[] = [await people(), await ask('requests', 'POST', { id: 'r1', decision: 'approve' }), await ask('pack-move', 'POST', { athleteId: MEMBER, toGroupId: null })];
    for (const body of [{ id: MEMBER, pendingGroupId: G3 }, { id: YOUNG, pendingGroupId: G2 }, { id: LOOSE, groupId: G1 }, { id: MEMBER, groupId: null }, { id: ELSEWHERE, groupId: OTHER }]) out.push(await put(body));
    out.push(await ask('update-group', 'POST', { email: '3@example.test', groupId: G3 }), db.tables.athletes, db.tables.group_change_requests.map((r) => r.status), moves().map((m) => [m.athlete_id, m.from_group_id, m.to_group_id]));
    const text = JSON.stringify(out).replace(/20\d\d-\d\d-\d\dT[\d:.]+Z/g, 'NOW').replace(/("from"|"fromDate"|"pending_group_from"):"[^"]*"/g, '$1:0');
    expect(createHash('sha256').update(text).digest('hex')).toBe('f4a3be4071ba383eb940e4552686ec8c78405c42fc3264effaa664d66f89460b');
  }, 60_000);
});

describe('pack_manage_right', () => {
  beforeEach(() => { turn('pack_manage_right'); close('academy_manages_club_packs'); });

  it.each(ALL)('%s: everything as before', async (role) => {
    as(role);
    expect((await ask('groups', 'POST', { name: 'New' })).status).toBe(200);
    expect((await ask('groups', 'PUT', { id: G1, name: 'Group 1x', paceOffsetSeconds: 3 })).status).toBe(200);
    expect((await ask('groups', 'DELETE', undefined, `?id=${OTHER}`)).status).toBe(200);
    for (const body of [{ id: MEMBER, groupId: G2 }, { id: MEMBER, pendingGroupId: G3 }, { id: MEMBER, status: 'paused' }, { id: YOUNG, groupId: null }]) expect((await put(body)).status).toBe(200);
    expect((await ask('athletes', 'POST', { name: 'N', email: 'n@example.test' })).status).toBe(200);
    expect((await ask('update-group', 'POST', { email: '1@example.test', groupId: G3 })).status).toBe(200);
    expect((await ask('caps', 'GET')).body.packs.manage).toBe('all');
  });

  it.each(ACADEMY)('%s: never a pack itself, and no new club person', async (role) => {
    as(role);
    const packsBefore = JSON.stringify(db.tables.groups); const n = db.tables.athletes.length;
    for (const [path, method, body, q] of [
      ['groups', 'POST', { name: 'New' }], ['groups', 'PUT', { id: G1, name: 'x' }], ['groups', 'PUT', { id: G1, description: 'x' }], ['groups', 'DELETE', undefined, `?id=${G1}`],
      ['athletes', 'POST', { name: 'N', email: 'n@example.test' }], ['athletes', 'POST', { publicLink: true }],
    ] as Array<[string, string, unknown, string?]>) {
      expect(await ask(path, method, body, q), `${method} ${path}`).toMatchObject({ status: 403, body: { code: 'packs_manage_required' } });
    }
    expect(JSON.stringify(db.tables.groups)).toBe(packsBefore);
    expect(db.tables.athletes).toHaveLength(n);
  });

  it.each(ACADEMY)('%s: a club person\'s pack and status are refused, and nothing is written', async (role) => {
    as(role);
    const before = JSON.stringify(row(MEMBER));
    for (const body of [{ groupId: G2 }, { groupId: null }, { pendingGroupId: G2 }, { pendingGroupId: null }, { status: 'paused' }, { status: 'removed' }, { groupId: G2, isAcademy: true }]) {
      expect(await put({ id: MEMBER, ...body }), JSON.stringify(body)).toMatchObject({ status: 403, body: { code: 'not_in_academy' } });
    }
    expect(await ask('update-group', 'POST', { email: '1@example.test', groupId: G2 })).toMatchObject({ status: 403, body: { code: 'not_in_academy' } });
    expect(await ask('update-group', 'POST', { email: '1@example.test' })).toMatchObject({ status: 403 });
    expect(JSON.stringify(row(MEMBER))).toBe(before);
  });

  it.each(ACADEMY)('%s: what the academy\'s screens do goes on: an academy person\'s pack and status, an applicant, out of the academy, their own pack', async (role) => {
    as(role);
    for (const body of [{ id: TRAINEE, groupId: G2 }, { id: TRAINEE, pendingGroupId: G3 }, { id: TRAINEE, status: 'paused' }, { id: TRAINEE, status: 'active', groupId: null }, { id: APPLICANT, groupId: G1 },
      { id: TRAINEE, isAcademy: true }, { id: TRAINEE, groupId: G2, isAcademy: true }, { id: ME, groupId: G3 }, { id: ME, pendingGroupId: G1 }]) {
      expect((await put(body)).status, JSON.stringify(body)).toBe(200);
    }
    expect((await ask('update-group', 'POST', { email: '2@example.test', groupId: G3 })).body.athlete).toMatchObject({ group_id: G3, email: '2@example.test' });
    expect(row(TRAINEE).group_id).toBe(G3);
    expect((await put({ id: TRAINEE, isAcademy: false })).body.athlete).toMatchObject({ is_academy: false, email: '2@example.test' });
    expect((await ask('athletes', 'GET')).status).toBe(200);
    expect((await ask('groups', 'GET')).body.groups).toHaveLength(4);
    expect((await ask('caps', 'GET')).body.packs.manage).toBe('academy');
  });

  it.each(['academy manager', 'academy coach', 'academy manager with both switches'])('%s: a club person is not put into the academy here, alone or with a pack, and so cannot be moved or paused after it', async (who) => {
    if (who.endsWith('switches')) turn('academy_manages_club_packs');
    as(who.replace(' with both switches', ''));
    const before = JSON.stringify([row(MEMBER), row(ME)]);
    for (const body of [{ id: MEMBER, isAcademy: true }, { id: MEMBER, isAcademy: false }, { id: ME, isAcademy: true }]) {
      expect(await put(body), JSON.stringify(body)).toMatchObject({ status: 403, body: { code: 'packs_manage_required' } });
    }
    for (const more of [{ groupId: G2 }, { status: 'paused' }]) expect((await put({ id: MEMBER, isAcademy: true, ...more })).status).toBe(403);
    expect(JSON.stringify([row(MEMBER), row(ME)])).toBe(before);
  });

  it.each(ALL)('%s: in and out of the academy as before', async (role) => {
    as(role);
    expect((await put({ id: MEMBER, isAcademy: true })).body.athlete).toMatchObject({ is_academy: true, email: '1@example.test' });
    expect((await put({ id: MEMBER, isAcademy: false })).body.athlete).toMatchObject({ is_academy: false });
  });

  it('a member: their own pack as before, and nobody else', async () => {
    as('runner');
    expect((await put({ id: ME, groupId: G3 })).status).toBe(200);
    expect((await put({ id: MEMBER, groupId: G3 })).body).toEqual({ error: 'You can only update your own profile' });
    expect((await ask('update-group', 'POST', { email: 'me@example.test', groupId: G1 })).status).toBe(200);
    expect((await ask('groups', 'POST', { name: 'x' })).body).toEqual({ error: 'Staff access required' });
    expect((await ask('caps', 'GET')).body.packs).not.toHaveProperty('manage');
  });

  it('the switch that cannot be read: the academy\'s staff write nothing; an admin is not asked', async () => {
    h.broken = 'feature_enablements';
    vi.spyOn(console, 'error').mockImplementation(() => {});
    as('academy manager');
    expect((await put({ id: MEMBER, groupId: G2 })).status).toBe(500);
    expect((await ask('groups', 'DELETE', undefined, `?id=${G1}`)).status).toBe(500);
    expect([row(MEMBER).group_id, !!packRow(G1)]).toEqual([G1, true]);
    as('admin');
    expect((await put({ id: MEMBER, groupId: G2 })).status).toBe(200);
    vi.restoreAllMocks();
  });
});

describe('academy_manages_club_packs', () => {
  const on = () => { turn('pack_manage_right'); turn('academy_manages_club_packs'); as('academy manager'); row(LOOSE).birth_date = '1980-01-01'; };

  it('moves club people from one of packs 1-3 to another, by either route', async () => {
    on();
    for (const [pid, to] of [[MEMBER, G2], [MEMBER, G3]] as Array<[string, string]>) {
      expect((await put({ id: pid, groupId: to })).status).toBe(200);
      expect(row(pid).group_id).toBe(to);
    }
    expect((await put({ id: MEMBER, pendingGroupId: G1 })).status).toBe(200);
    expect((await ask('pack-move', 'POST', { athleteId: MEMBER, toGroupId: G1 })).body).toMatchObject({ moved: true });
    db.tables.group_change_requests.push({ id: 'r1', athlete_id: MEMBER, from_group_id: G1, to_group_id: G2, status: 'pending' });
    expect((await ask('requests', 'POST', { id: 'r1', decision: 'approve' })).body).toMatchObject({ ok: true, moved: true });
    expect(row(MEMBER).group_id).toBe(G2);
    expect((await ask('caps', 'GET')).body.packs).toEqual({ move: 'academy', manage: 'academy_and_packs' });
  });

  it('to the fourth pack too, by its goal', async () => {
    on();
    packRow(OTHER).pace_profile = { marathonGoal: 'SUB 2:50' };
    expect((await put({ id: MEMBER, groupId: OTHER })).status).toBe(200);
    expect((await people()).body.packs.map((p: Row) => [p.n, p.id])).toEqual([[1, G1], [2, G2], [3, G3], [4, OTHER]]);
  });

  it.each([['under 21 by the birth date', YOUNG], ['marked as youth', MARKED], ['with the role u21', U21], ['not let in yet', WAITS], ['removed', GONE], ['in a group that is not pack 1-3', ELSEWHERE]])('not somebody %s', async (_w, pid) => {
    on();
    const before = JSON.stringify(row(pid));
    expect((await put({ id: pid, groupId: G2 })).status).toBe(403);
    expect((await put({ id: pid, pendingGroupId: G2 })).status).toBe(403);
    expect((await ask('pack-move', 'POST', { athleteId: pid, toGroupId: G2 })).status).toBe(403);
    expect(JSON.stringify(row(pid))).toBe(before);
  });

  it('not to a group outside packs 1-3, not a status, not a pack itself, not its paces, name or marathon goal', async () => {
    on();
    expect((await put({ id: MEMBER, groupId: OTHER })).status).toBe(403);
    expect((await put({ id: MEMBER, status: 'paused' })).status).toBe(403);
    expect((await put({ id: MEMBER, groupId: G2, status: 'removed' })).status).toBe(403);
    expect((await ask('groups', 'POST', { name: 'x' })).status).toBe(403);
    expect((await ask('groups', 'DELETE', undefined, `?id=${G1}`)).status).toBe(403);
    expect((await ask('athletes', 'POST', { name: 'N', email: 'n@example.test' })).status).toBe(403);
    const before = JSON.stringify(db.tables.groups);
    for (const more of [{ name: 'x' }, { paceOffsetSeconds: 1 }, { level: 'fast' }, { marathonGoal: 'SUB 2:00' }, {}]) {
      expect((await ask('groups', 'PUT', { id: G1, ...(Object.keys(more).length ? { description: 'line' } : {}), ...more })).status).toBe(403);
    }
    expect((await ask('groups', 'PUT', { id: OTHER, description: 'line' })).status).toBe(403);
    expect(JSON.stringify(db.tables.groups)).toBe(before);
    expect(row(MEMBER)).toMatchObject({ group_id: G1, status: 'active' });
  });

  it('the moved club person\'s address is in no answer to an academy manager; a club coach gets it as before', async () => {
    on();
    const every = async () => [
      await put({ id: MEMBER, groupId: G2 }), await put({ id: MEMBER, groupId: G1 }), await ask('update-group', 'POST', { email: '1@example.test', groupId: G3 }),
      await put({ id: MEMBER, pendingGroupId: G1 }), await ask('pack-move', 'POST', { athleteId: MEMBER, toGroupId: G1 }),
    ];
    const mine = await every();
    expect(mine.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(JSON.stringify(mine)).not.toMatch(/@|tel-1|"email"|"phone"/);
    expect([mine[0].body.athlete, mine[2].body.athlete]).toMatchObject([{ id: MEMBER, name: 'p1', group_id: G2 }, { id: MEMBER, name: 'p1', group_id: G3 }]);
    as('club coach');
    const coach = await every();
    expect([coach[0].body.athlete.email, coach[2].body.athlete.email]).toEqual(['1@example.test', '1@example.test']);
  });

  it.each(['paused', 'disconnected'])('update-group with a pack: a club person who is %s stays so for an academy manager, and so does their week', async (status) => {
    on();
    Object.assign(row(MEMBER), { status, week_start_day: 0 });
    expect((await ask('update-group', 'POST', { email: '1@example.test', groupId: G2, weekStartDay: 1 })).status).toBe(200);
    expect(row(MEMBER)).toMatchObject({ group_id: G2, status, week_start_day: 0 });
    as('club coach');
    await ask('update-group', 'POST', { email: '1@example.test', groupId: G3, weekStartDay: 1 });
    expect(row(MEMBER)).toMatchObject({ group_id: G3, status: 'active', week_start_day: 1 });
  });

  const everyWay = async (pid: string) => {
    const out: number[] = [];
    for (const from of [G1, null]) { // a move and a take out; then an add
      row(pid).group_id = from;
      const before = JSON.stringify(row(pid));
      for (const to of from ? [G2, null] : [G2]) {
        out.push((await put({ id: pid, groupId: to })).status, (await put({ id: pid, pendingGroupId: to })).status, (await ask('pack-move', 'POST', { athleteId: pid, toGroupId: to })).status);
        if (to) out.push((await ask('pack-move', 'POST', { athleteId: pid, toGroupId: to, dryRun: true })).status, (await ask('update-group', 'POST', { email: row(pid).email, groupId: to })).status);
      }
      // Of a request: this one, not the account.
      db.tables.group_change_requests.splice(0, 9, { id: 'r1', athlete_id: pid, from_group_id: from, to_group_id: G2, status: 'pending' });
      expect((await ask('requests', 'POST', { id: 'r1', decision: 'approve' })).status).toBe(400);
      expect(JSON.stringify(row(pid))).toBe(before);
      expect(db.tables.group_change_requests[0].status).toBe('pending');
    }
    return [...new Set(out)];
  };

  it.each([
    ['no birth date', { birth_date: null }], ['an empty birth date', { birth_date: '' }], ['a birth date, and a mark that was never set', { is_youth: null }],
    ['the role u21 as a second role', { extra_roles: ['u21'] }], ['a birth date under 21', { birth_date: '2010-01-01' }],
  ])('not surely an adult (%s): not moved, added, taken out or approved, by any route', async (_w, o) => {
    on();
    Object.assign(row(MEMBER), o);
    expect(await everyWay(MEMBER)).toEqual([403]);
  });

  it('the ages that cannot be read: nobody of the club is moved, an academy person is', async () => {
    on();
    h.broken = 'ages';
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await everyWay(MEMBER)).toEqual([403]);
    expect((await put({ id: TRAINEE, groupId: G2 })).status).toBe(200);
    vi.restoreAllMocks();
  });

  it('an academy person with no birth date is managed as before, and the age is nobody\'s question for a club coach', async () => {
    on();
    row(TRAINEE).birth_date = null; row(MEMBER).birth_date = null;
    expect((await put({ id: TRAINEE, groupId: G2 })).status).toBe(200);
    expect((await ask('pack-move', 'POST', { athleteId: TRAINEE, toGroupId: G3 })).status).toBe(200);
    h.broken = 'ages';
    as('club coach');
    expect((await put({ id: MEMBER, groupId: G2 })).status).toBe(200);
  });

  it('an academy coach gets nothing by it; one manager can have it alone; nobody while viewing as someone', async () => {
    turn('pack_manage_right'); close('academy_manages_club_packs');
    turn('academy_manages_club_packs', { scope_type: 'athlete', scope_id: ME });
    as('academy coach');
    expect((await put({ id: MEMBER, groupId: G2 })).status).toBe(403);
    expect((await people()).status).toBe(403);
    as('academy manager', { athleteId: id(51) }); db.tables.athletes.push({ ...row(ME), id: id(51) });
    expect((await put({ id: MEMBER, groupId: G2 })).status).toBe(403);
    as('academy manager');
    expect((await put({ id: MEMBER, groupId: G2 })).status).toBe(200);
    as('academy manager', { viewingAsBy: 'boss@example.test' });
    expect((await put({ id: MEMBER, groupId: G1 })).status).toBe(403);
  });

  it('turned 21 or not is read again right before the move', async () => {
    on();
    h.onPreview = () => { row(MEMBER).is_youth = true; };
    expect((await ask('pack-move', 'POST', { athleteId: MEMBER, toGroupId: G2 })).status).toBe(403);
    expect(row(MEMBER).group_id).toBe(G1);
  });
});

describe('academy_manages_club_packs by itself, as it comes: no row at all', () => {
  const CLUB_ADDRESS = 'coach-row@example.test';
  beforeEach(() => { as('academy manager'); row(LOOSE).birth_date = '1980-01-01'; });
  const request = (pid: string, to: string) => db.tables.group_change_requests.splice(0, 9, { id: 'r1', athlete_id: pid, from_group_id: row(pid).group_id, to_group_id: to, status: 'pending' });
  const approve = () => ask('requests', 'POST', { id: 'r1', decision: 'approve' });

  it('an academy manager moves and undoes between packs 1-3 by every route, each with who, whom, from and to, and no address in any answer', async () => {
    const mark = (from: string, to: string) => ({ athlete_id: MEMBER, from_group_id: from, to_group_id: to, moved_by_athlete_id: ME, moved_by_email: 'me@example.test', from_date: expect.stringMatching(/^20\d\d-/) });
    const answers = [
      await ask('pack-move', 'POST', { athleteId: MEMBER, toGroupId: G2 }), await ask('pack-move', 'POST', { athleteId: MEMBER, toGroupId: G1 }), // and the undo
      await put({ id: MEMBER, groupId: G3 }), await ask('update-group', 'POST', { email: '1@example.test', groupId: G2 }),
    ];
    request(MEMBER, G1);
    answers.push(await approve());
    expect(answers.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(answers[4].body).toEqual({ ok: true, status: 'approved', moved: true });
    expect(moves()).toMatchObject([mark(G1, G2), mark(G2, G1), mark(G1, G3), mark(G3, G2), mark(G2, G1)]);
    expect(JSON.stringify(answers)).not.toMatch(/@|tel-1|birth|"email"|"phone"/);
    expect((await ask('caps', 'GET')).body.packs).toEqual({ move: 'academy', manage: 'academy_and_packs' });
    expect((await people()).body).toMatchObject({ right: 'academy_and_packs', noPackNotShown: 0 });
  });

  it.each(['alone', 'with pack_manage_right'])('not out of every pack, and nobody who is in none into one, by any route: a refusal of its own (%s)', async (how) => {
    if (how !== 'alone') turn('pack_manage_right');
    const before = JSON.stringify([row(MEMBER), row(LOOSE)]);
    request(LOOSE, G2);
    const said = [
      await put({ id: MEMBER, groupId: null }), await put({ id: MEMBER, groupId: '' }), await ask('pack-move', 'POST', { athleteId: MEMBER, toGroupId: null }), await ask('pack-move', 'POST', { athleteId: MEMBER, toGroupId: null, dryRun: true }),
      await put({ id: LOOSE, groupId: G2 }), await put({ id: LOOSE, pendingGroupId: G2 }), await ask('pack-move', 'POST', { athleteId: LOOSE, toGroupId: G2 }),
      await ask('update-group', 'POST', { email: '9@example.test', groupId: G2 }),
    ];
    for (const r of said) expect(r).toMatchObject({ status: 403, body: { code: 'between_packs_only' } });
    expect(await approve()).toMatchObject({ status: 400, body: { code: 'between_packs_only' } });
    expect(JSON.stringify([row(MEMBER), row(LOOSE)])).toBe(before);
    expect([moves(), db.tables.group_change_requests[0].status]).toEqual([[], 'pending']);
    // An academy person: as before, both ways.
    for (const to of [null, G2]) expect((await ask('pack-move', 'POST', { athleteId: TRAINEE, toGroupId: to })).status).toBe(200);
  });

  it('a change for Saturday and its undo are recorded once each', async () => {
    for (const to of [G2, G2, null, null]) expect((await put({ id: MEMBER, pendingGroupId: to })).status).toBe(200);
    expect(moves()).toMatchObject([
      { from_group_id: G1, to_group_id: G2, reason: 'scheduled', cancelled_pending_group_id: null, moved_by_athlete_id: ME },
      { from_group_id: G1, to_group_id: G1, reason: 'scheduled change cancelled', cancelled_pending_group_id: G2, moved_by_athlete_id: ME },
    ]);
    // Into the pack they are in: it cancels what waits, as it always did.
    await put({ id: MEMBER, pendingGroupId: G3 });
    expect((await put({ id: MEMBER, groupId: G1 })).status).toBe(200);
    expect(row(MEMBER)).toMatchObject({ group_id: G1, pending_group_id: null, pending_group_from: null });
    expect(moves()).toHaveLength(4);
  });

  it('two at once: the first one stands and the other hears that they were moved meanwhile; the same one twice is one move', async () => {
    const both = await Promise.all([put({ id: MEMBER, groupId: G2 }), put({ id: MEMBER, groupId: G3 })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(row(MEMBER).group_id).toBe(both[0].status === 200 ? G2 : G3);
    moves().reduce((from, m) => { expect(m.from_group_id).toBe(from); return m.to_group_id; }, G1); // every step is on record
    moves().length = 0; row(MEMBER).group_id = G1;
    const same = await Promise.all([1, 2].map(() => ask('pack-move', 'POST', { athleteId: MEMBER, toGroupId: G2 })));
    expect(same.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(moves()).toHaveLength(1);
  });

  const MEANWHILE = { status: 409, body: { error: 'moved-meanwhile', code: 'conflict' } };
  const everyMove: Array<[string, () => Promise<{ status: number; body: Row }>]> = [
    ['the older screens', () => put({ id: MEMBER, groupId: G2 })], ['update-group', () => ask('update-group', 'POST', { email: '1@example.test', groupId: G2 })],
    ['a request', async () => { request(MEMBER, G2); return approve(); }], ['the runner\'s card', () => ask('pack-move', 'POST', { athleteId: MEMBER, toGroupId: G2 })],
  ];
  it.each(everyMove)('an admin puts them in another group at that very moment: they stay there, and what waited for Saturday stays too (%s)', async (_w, move) => {
    Object.assign(row(MEMBER), { pending_group_id: G3, pending_group_from: '2099-01-03' });
    h.onMove = () => { row(MEMBER).group_id = OTHER; };
    expect(await move()).toEqual(MEANWHILE);
    expect(row(MEMBER)).toMatchObject({ group_id: OTHER, pending_group_id: G3, pending_group_from: '2099-01-03' });
    expect(moves()).toMatchObject([{ from_group_id: OTHER, to_group_id: G2 }, { from_group_id: G2, to_group_id: OTHER, reason: 'moved meanwhile, put back' }]);
    if (_w === 'a request') expect(db.tables.group_change_requests[0].status).toBe('pending');
  });

  it.each(everyMove)('and just before it: nothing is written at all (%s)', async (_w, move) => {
    // The last read before the move is the one that asks for the pack and for what waits.
    h.onQuery = (q) => { if (q.table === 'athletes' && q.columns === 'group_id, pending_group_id, pending_group_from') row(MEMBER).group_id = OTHER; };
    expect(await move()).toEqual(MEANWHILE);
    expect([row(MEMBER).group_id, moves()]).toEqual([OTHER, []]);
  });

  it('they cannot be put back: a failure, and the move that stands is on record', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    h.onMove = () => { row(MEMBER).group_id = OTHER; };
    const rpc = db.client.rpc;
    let n = 0;
    db.client.rpc = async (f: string, a: Row) => (++n === 2 ? { data: null, error: { code: '57014', message: 'canceled' } } : rpc(f, a));
    expect((await put({ id: MEMBER, groupId: G2 })).status).toBe(500);
    expect(row(MEMBER).group_id).toBe(G2);
    expect(moves()).toMatchObject([{ from_group_id: OTHER, to_group_id: G2 }]);
    vi.restoreAllMocks();
  });

  const breaks = (table: string, op: string) => { h.onQuery = (q) => q.table === table && q.op === op; };
  it.each([[G2, 'scheduled'], [null, 'scheduled change cancelled']])('a Saturday change (to %s) whose write fails is on record as unconfirmed, and trying again is the same row', async (to, reason) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    if (!to) Object.assign(row(MEMBER), { pending_group_id: G3, pending_group_from: '2099-01-03' });
    const before = JSON.stringify(row(MEMBER));
    breaks('athletes', 'update');
    for (let i = 0; i < 2; i++) expect((await put({ id: MEMBER, pendingGroupId: to })).status).toBe(500);
    expect(JSON.stringify(row(MEMBER))).toBe(before);
    expect(moves().map((m) => m.reason)).toEqual(['saturday-unconfirmed']);
    h.onQuery = null;
    expect((await put({ id: MEMBER, pendingGroupId: to })).status).toBe(200);
    expect([row(MEMBER).pending_group_id, moves().map((m) => m.reason)]).toEqual([to, [reason]]);
    vi.restoreAllMocks();
  });

  it('the record that cannot be confirmed: the change is saved, and its row is there', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    breaks('athlete_group_moves', 'update');
    expect((await put({ id: MEMBER, pendingGroupId: G2 })).status).toBe(200);
    expect([row(MEMBER).pending_group_id, moves().map((m) => m.reason)]).toEqual([G2, ['saturday-unconfirmed']]);
    vi.restoreAllMocks();
  });

  it('two Saturday taps at the same instant are one row; two different ones: one is saved, the other hears it; again after an undo is a new row', async () => {
    const same = await Promise.all([1, 2].map(() => put({ id: MEMBER, pendingGroupId: G2 })));
    expect(same.map((r) => r.status)).toEqual([200, 200]);
    expect(same.filter((r) => r.body.alreadyWaiting)).toHaveLength(1);
    expect(moves().map((m) => m.reason)).toEqual(['scheduled']);
    const undone = await Promise.all([1, 2].map(() => put({ id: MEMBER, pendingGroupId: null })));
    expect(undone.map((r) => r.body)).toEqual([{ pendingGroup: null }, { pendingGroup: null }]);
    expect(moves().map((m) => m.reason)).toEqual(['scheduled', 'scheduled change cancelled']);
    moves().forEach((m, i) => { m.created_at = `2026-01-0${i + 1}`; });
    await put({ id: MEMBER, pendingGroupId: G2 });
    expect(moves().map((m) => m.reason)).toEqual(['scheduled', 'scheduled change cancelled', 'scheduled']);
    await put({ id: MEMBER, pendingGroupId: null });
    moves().length = 0;
    const two = await Promise.all([G2, G3].map((to) => put({ id: MEMBER, pendingGroupId: to })));
    expect(two.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(moves().map((m) => m.reason).sort()).toEqual(['saturday-unconfirmed', 'scheduled']);
    expect(moves().find((m) => m.reason === 'scheduled')!.to_group_id).toBe(row(MEMBER).pending_group_id);
  });

  it('a Saturday change is not saved for somebody an admin has just put in another group', async () => {
    h.onQuery = (q) => { if (q.table === 'athletes' && q.op === 'update') row(MEMBER).group_id = OTHER; };
    expect(await put({ id: MEMBER, pendingGroupId: G2 })).toEqual(MEANWHILE);
    expect([row(MEMBER).pending_group_id, moves().map((m) => m.reason)]).toEqual([null, ['saturday-unconfirmed']]);
  });

  it('no audit row, no change: the function that is missing, and the table that refuses', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const before = JSON.stringify(row(MEMBER));
    h.broken = 'move';
    request(MEMBER, G2);
    expect([(await put({ id: MEMBER, groupId: G2 })).status, (await ask('update-group', 'POST', { email: '1@example.test', groupId: G2 })).status, (await approve()).status,
      (await ask('pack-move', 'POST', { athleteId: MEMBER, toGroupId: G2 })).status]).toEqual([500, 500, 500, 409]);
    h.broken = 'athlete_group_moves';
    expect((await put({ id: MEMBER, pendingGroupId: G2 })).status).toBe(500);
    expect(JSON.stringify(row(MEMBER))).toBe(before);
    expect(db.tables.group_change_requests[0].status).toBe('pending');
    vi.restoreAllMocks();
  });

  it.each<[string, Row]>([
    ['an admin', { role: 'admin' }], ['an admin by a second role', { extra_roles: ['admin'] }], ['a super user', { is_super_user: true }], ['the club\'s own address', { email: CLUB_ADDRESS }],
    ['under 21', { birth_date: '2010-01-01' }], ['with no birth date', { birth_date: null }], ['with the youth mark', { is_youth: true }], ['with the role u21', { extra_roles: ['u21'] }],
    ['who waits to be let in', { approved: false }], ['in a group that is not pack 1-3', { group_id: OTHER }],
  ])('not somebody %s, by any route, and nothing says why', async (_w, o) => {
    db.tables.coaches.push({ id: 'c1', email: CLUB_ADDRESS });
    Object.assign(row(MEMBER), o);
    const before = JSON.stringify(row(MEMBER));
    request(MEMBER, G2);
    const said = [
      await put({ id: MEMBER, groupId: G2 }), await put({ id: MEMBER, pendingGroupId: G2 }), await put({ id: MEMBER, pendingGroupId: null }),
      await ask('update-group', 'POST', { email: row(MEMBER).email, groupId: G2 }), await ask('pack-move', 'POST', { athleteId: MEMBER, toGroupId: G2 }),
      await ask('pack-move', 'POST', { athleteId: MEMBER, toGroupId: G2, dryRun: true }),
    ];
    expect(said.map((r) => r.status)).toEqual(said.map(() => 403));
    // This request, not the account: apps say of a 403 that the account may not decide requests.
    expect(await approve()).toEqual({ status: 400, body: { error: 'This request is not yours to approve', code: 'request_not_allowed' } });
    expect(db.tables.group_change_requests[0].status).toBe('pending');
    expect(new Set(said.map((r) => r.body.code))).toEqual(new Set(['packs_manage_required', 'not_in_academy']));
    expect(JSON.stringify(said.map((r) => r.body))).not.toMatch(/birth|under|super|youth/i);
    expect(JSON.stringify(row(MEMBER))).toBe(before);
    expect(moves()).toEqual([]);
  });

  it('nobody else gets it: an academy coach, a runner and a manager who views as someone', async () => {
    for (const [role, more] of [['academy coach', {}], ['runner', {}], ['academy manager', { viewingAsBy: 'boss@example.test' }]] as Array<[string, Row]>) {
      as(role, more);
      expect((await ask('pack-move', 'POST', { athleteId: MEMBER, toGroupId: G2 })).status, role).toBe(403);
      expect((await people()).status, role).toBe(role === 'runner' ? 403 : 404);
      expect((await ask('caps', 'GET')).body.packs, role).not.toHaveProperty('manage');
    }
    as('runner');
    expect((await put({ id: MEMBER, groupId: G2 })).status).toBe(403);
    expect([row(MEMBER).group_id, moves()]).toEqual([G1, []]);
  });

  it('nobody loses anything: an admin, a club coach and an academy coach do what they did', async () => {
    for (const role of ['admin', 'club coach', 'manager and club coach', 'academy coach']) {
      as(role);
      expect((await put({ id: YOUNG, groupId: G2 })).body.athlete, role).toMatchObject({ group_id: G2, email: '3@example.test' });
      expect((await put({ id: YOUNG, groupId: null })).status, role).toBe(200);
      expect((await put({ id: MEMBER, status: 'paused' })).status, role).toBe(200);
      expect((await ask('groups', 'PUT', { id: G1, paceOffsetSeconds: 25 })).status, role).toBe(200);
    }
    expect(moves()).toEqual([]);
  });

  it('a pack\'s goal line is not opened by it: nothing says who changed one', async () => {
    const before = JSON.stringify(packRow(G1));
    await ask('groups', 'PUT', { id: G1, description: 'a line' });
    expect(JSON.stringify(packRow(G1))).toBe(before);
  });

  it('an academy person is as before; a club person\'s pack never comes with a status or the academy', async () => {
    expect((await put({ id: TRAINEE, groupId: G2 })).body.athlete).toMatchObject({ group_id: G2, email: '2@example.test' });
    for (const more of [{ status: 'removed' }, { isAcademy: true }]) expect((await put({ id: MEMBER, groupId: G2, ...more })).status).toBe(403);
    expect(row(MEMBER)).toMatchObject({ group_id: G1, status: 'active', is_academy: false });
    as('academy manager', { canApprove: true }); // whoever lets people in chooses their pack
    expect((await put({ id: WAITS, groupId: G2 })).status).toBe(200);
  });

  it.each(['the club', 'this person'])('an off row for %s closes it', async (whom) => {
    turn('academy_manages_club_packs', whom === 'the club' ? undefined : { scope_type: 'athlete', scope_id: ME }, false);
    expect(await ask('pack-move', 'POST', { athleteId: MEMBER, toGroupId: G2 })).toMatchObject({ status: 403, body: { code: 'not_in_academy' } });
    expect((await people()).status).toBe(404);
    expect((await ask('caps', 'GET')).body.packs).toEqual({ move: 'academy' });
  });

  it('the switch that cannot be read is closed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    h.broken = 'feature_enablements';
    request(MEMBER, G2);
    expect([(await ask('pack-move', 'POST', { athleteId: MEMBER, toGroupId: G2 })).status, (await approve()).status, (await put({ id: MEMBER, groupId: G2 })).status, (await people()).status]).toEqual([403, 403, 500, 500]);
    expect((await ask('caps', 'GET')).body.packs).toEqual({ move: 'academy' });
    expect(row(MEMBER).group_id).toBe(G1);
    vi.restoreAllMocks();
  });
});

describe('the goal line', () => {
  const profile = (gid = G1) => packRow(gid).pace_profile as Row;
  const lineOf = async (gid = G1) => (await ask('groups', 'GET')).body.groups.find((g: Row) => g.id === gid);

  it('is written, cut at 120, cleared, and touches no pace', async () => {
    turn('pack_manage_right'); turn('academy_manages_club_packs'); as('academy manager');
    const paces = { ...profile() };
    expect((await ask('groups', 'PUT', { id: G1, description: '  strong marathon  ' })).status).toBe(200);
    expect(profile()).toEqual({ ...paces, description: 'strong marathon' });
    await ask('groups', 'PUT', { id: G1, description: 'x'.repeat(130) });
    expect(profile().description).toHaveLength(120);
    expect((await ask('groups', 'PUT', { id: G1, description: 5 })).status).toBe(400);
    await ask('groups', 'PUT', { id: G1, description: null });
    expect(profile()).toEqual(paces);
  });

  it('an edit of the paces keeps it, also after the switch is off', async () => {
    turn('pack_manage_right'); as('club coach');
    await ask('groups', 'PUT', { id: G1, description: 'line' });
    await ask('groups', 'PUT', { id: G1, paceOffsetSeconds: 40 });
    expect(profile()).toMatchObject({ offsetSeconds: 40, marathonGoal: 'SUB 2:10', description: 'line' });
    db.tables.feature_enablements.length = 0;
    await ask('groups', 'PUT', { id: G1, marathonGoal: 'SUB 2:15', description: 'not read' });
    expect(profile()).toMatchObject({ offsetSeconds: 40, marathonGoal: 'SUB 2:15', description: 'line' });
  });

  it('staff read it, on the first and on the kept answer; members never; with the switch off nobody', async () => {
    turn('pack_manage_right');
    profile().description = 'staff words';
    for (const role of ['academy coach', 'runner', 'admin', 'runner']) {
      as(role);
      const text = JSON.stringify((await ask('groups', 'GET')).body);
      expect(text.includes('staff words'), role).toBe(role !== 'runner');
    }
    as('admin');
    expect(await lineOf()).toMatchObject({ description: 'staff words', marathonGoal: 'SUB 2:10' });
    expect(await lineOf(G2)).not.toHaveProperty('description');
    db.tables.feature_enablements.length = 0;
    expect(await lineOf()).not.toHaveProperty('description');
  });

  it('is in no public list of packs', async () => {
    profile().description = 'staff words';
    const pub = await (await import('@/app/api/public/groups/route')).GET();
    const text = JSON.stringify(await pub.json());
    expect(text).toContain(G1);
    expect(text).not.toContain('staff words');
  });
});

describe('GET /api/admin/pack-people', () => {
  it('names and nothing more; a manager gets no club person under 21, no one who waits or left, and no academy person is lost', async () => {
    turn('pack_manage_right'); turn('academy_manages_club_packs'); as('academy manager');
    row(YOUNG).name = 'young words'; row(LOOSE).birth_date = '1980-01-01';
    db.tables.athletes.push({ ...row(MEMBER), id: id(61), name: 'unknown words', birth_date: null }, { ...row(MEMBER), id: id(62), name: 'unknown words', birth_date: null, group_id: null });
    db.tables.athletes.push({ ...row(TRAINEE), id: id(60), name: 'young trainee', is_youth: true });
    (packRow(G1).pace_profile as Row).description = 'line';
    const r = await people();
    expect(r.status).toBe(200);
    expect(r.body.right).toBe('academy_and_packs');
    expect(r.body.packs.map((p: Row) => [p.n, p.id, p.goalLine])).toEqual([[1, G1, 'line'], [2, G2, null], [3, G3, null]]);
    expect(r.body.packs[0].people).toEqual([{ id: MEMBER, name: 'p1', isAcademy: false }, { id: TRAINEE, name: 'p2', isAcademy: true }, { id: id(60), name: 'young trainee', isAcademy: true }]);
    expect(r.body.noPack).toEqual([{ id: LOOSE, name: 'p9', isAcademy: false }]);
    expect(JSON.stringify(r.body)).not.toMatch(/@|tel-1|19\d\d|young words|unknown words|under|age|birth|email|phone/);
    // The young, the marked, the u21 and the one with no birth date: a number. Who waits or left is not in it.
    expect([r.body.packs.map((p: Row) => p.notShown), r.body.noPackNotShown]).toEqual([[4, 0, 0], 1]);
    as('club coach');
    const all = await people();
    expect(all.body.packs[0].people.map((p: Row) => p.id)).toEqual(expect.arrayContaining([YOUNG, id(61)]));
    expect(JSON.stringify(all.body)).not.toMatch(/notShown/i);
    as('runner');
    expect((await people()).status).toBe(403);
  });
  it('the ages that cannot be read: no club person is shown, all are counted; academy people are there', async () => {
    turn('pack_manage_right'); turn('academy_manages_club_packs'); as('academy manager');
    h.broken = 'ages';
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = await people();
    expect(r.status).toBe(200);
    expect(r.body.packs.map((p: Row) => [p.people.map((x: Row) => x.id), p.notShown])).toEqual([[[TRAINEE], 4], [[], 1], [[], 0]]);
    expect([r.body.noPack, r.body.noPackNotShown]).toEqual([[], 1]);
    vi.restoreAllMocks();
  });
  it('404 while the switch is off, and a failed read is a failure', async () => {
    as('admin');
    expect((await people()).status).toBe(404);
    turn('pack_manage_right');
    h.broken = 'athletes';
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await people()).status).toBe(500);
    vi.restoreAllMocks();
  });
});
