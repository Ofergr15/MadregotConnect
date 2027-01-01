import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { ROLES } from './helpers/roleGateMatrix';
import { staffMaySeePain } from '@/lib/feedback/pain';
import { mayToggle } from '@/lib/features/flags';
import type { AccessMap, MapPerson } from '@/lib/access/access-map';

/**
 * GET /api/admin/access/map (rows 20 and 23): admins only, off by default, nobody under 21 in it, and a part that was not read
 * is null. The real route on the memory database; only the session is faked.
 */
const h = vi.hoisted(() => ({ user: null as unknown }));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth-session')>()),
  requireSession: async () => (h.user ? { ok: true, user: h.user } : { ok: false, status: 401, error: 'Missing bearer token' }),
}));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<typeof import('@/lib/maintenance')>()), readMaintenance: async () => ({ on: false, allow: [] }) }));
let db: ReturnType<typeof createMemoryDb>;
let broken: string[] = [];
let brokenFeature = '';
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const { COACH_ID } = await import('@/lib/constants');
const { GET } = await import('@/app/api/admin/access/map/route');

const FLAG = 'native_mgmt_access_map';
const get = async () => { const r = await GET(new Request('http://x/api/admin/access/map')); return { status: r.status, body: await r.json(), cache: r.headers.get('cache-control') }; };
const map = async (): Promise<AccessMap> => (await get()).body;
const who = (m: AccessMap, id: string) => m.people.find((p) => p.id === id) as MapPerson;
const row = (feature: string, scope_type: string, scope_id: string, enabled = true) =>
  db.tables.feature_enablements.push({ feature, scope_type, scope_id, enabled, set_by: 'x', set_at: 'now' });

const ids = Object.fromEntries(['admin', 'adminApprover', 'manager', 'coach', 'academyCoach', 'both', 'names', 'numbers', 'grant', 'plain', 'left', 'youth', 'u21', 'youthStaff',
  't1', 't2', 't3', 't4', 't5', 'online', 'lead', 'review', 'p1', 'p2', 'py', 'pr'].map((k) => [k, uid()])) as Record<string, string>;

beforeEach(() => {
  broken = []; brokenFeature = '';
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
    fail: (q) => (broken.includes(q.table) || (brokenFeature && q.table === 'feature_enablements' && q.filters.join(' ').includes(brokenFeature)) ? { code: '57014', message: 'timeout' } : null),
  });
  const add = (id: string, name: string, more: Record<string, unknown> = {}) => db.tables.athletes.push(
    { id, coach_id: COACH_ID, name, email: `${name}@example.com`, phone: '050-1234567', role: 'runner', extra_roles: [], status: 'active', approved: true, group_id: ids.p1, ...more });
  add(ids.admin, 'Admin', { role: 'admin' });
  add(ids.adminApprover, 'Boss', { role: 'admin', is_approver: true });
  add(ids.manager, 'Manager', { extra_roles: ['academy_manager'] });
  add(ids.coach, 'Coach', { role: 'coach' });
  add(ids.academyCoach, 'Mentor', { role: 'academy_coach' });
  add(ids.both, 'Both', { role: 'coach', extra_roles: ['academy_coach'] });
  add(ids.names, 'Names'); add(ids.numbers, 'Numbers'); add(ids.grant, 'Grant'); add(ids.plain, 'Plain', { group_id: null });
  add(ids.left, 'Left', { role: 'coach', status: 'removed' });
  add(ids.youth, 'Young', { is_youth: true, group_id: ids.py });
  add(ids.u21, 'Teen', { role: 'u21', is_academy: true, academy_coach_id: ids.academyCoach });
  add(ids.youthStaff, 'YoungCoach', { role: 'coach', is_youth: true });
  add(ids.t1, 'Ta', { is_academy: true, academy_coach_id: ids.academyCoach, academy_track: 'frontal' });
  add(ids.t2, 'Tb', { is_academy: true, academy_coach_id: ids.academyCoach, academy_track: 'online', group_id: null });
  add(ids.t3, 'Tc', { is_academy: true, group_id: ids.p2 });
  add(ids.t4, 'Td', { is_academy: true, academy_coach_id: ids.left, group_id: ids.p2 });
  add(ids.t5, 'Te', { is_academy: true, academy_coach_id: ids.academyCoach, status: 'removed' });
  add(ids.lead, 'Lead', { group_id: ids.p2 });
  add(ids.review, 'Review', { is_test_account: true, group_id: ids.pr });
  db.tables.academy_trainee_coaches.push({ athlete_id: ids.t2, coach_id: ids.manager, since: '2026-01-01', created_at: '2026-01-01' });
  for (const [id, name, marathonGoal] of [[ids.p2, 'Group 2', '3:30'], [ids.p1, 'Group 1', '3:00'], [ids.py, 'Youth', '4:00'], [ids.pr, 'Review', null]])
    db.tables.groups.push({ id, coach_id: COACH_ID, name, pace_profile: { marathonGoal }, created_at: '2026-01-01' });
  db.tables.pack_leaders.push({ pack_id: ids.p2, athlete_id: ids.lead }, { pack_id: ids.p2, athlete_id: ids.youth });
  db.tables.app_settings.push(
    { key: 'club_managers', value: JSON.stringify([ids.numbers, ids.youth]), updated_at: 'x' },
    { key: 'access_grants', value: JSON.stringify({ [ids.grant]: { content: { messages: 2 }, podium: { forOthers: true } }, [ids.youth]: { content: { photos: 3 } } }), updated_at: 'x' },
  );
  row(FLAG, 'athlete', ids.admin);
  row('inquiries_access', 'athlete', ids.adminApprover); row('inquiries_access', 'athlete', ids.names); row('inquiries_access', 'athlete', ids.youth);
  row('inquiries_access', 'athlete', ids.coach, false); row('inquiries_access', 'role', 'coach');
});

describe('the door', () => {
  it('an admin and the super user, and nobody else, whatever the switch says', async () => {
    row(FLAG, 'club', '*');
    for (const [name, user] of Object.entries(ROLES)) {
      h.user = { ...user, athleteId: ids.admin }; // somebody who exists: the switch is read for a real person
      expect([name, (await get()).status]).toEqual([name, name === 'admin' || name === 'super' ? 200 : 403]);
    }
    h.user = null;
    expect((await get()).status).toBe(401);
  });

  it('off by default: 404, and nothing of the club is read', async () => {
    db.tables.feature_enablements.length = 0;
    const r = await get();
    expect([r.status, r.body.code]).toEqual([404, 'not_found']);
    expect(db.log.some((q) => q.table === 'app_settings' || q.table === 'pack_leaders')).toBe(false);
  });

  it('only an admin may turn the switch on', () => {
    const t = { scopeType: 'athlete' as const, scopeId: ids.coach, athlete: { isAcademy: true, coachedByCaller: true }, feature: FLAG };
    expect(mayToggle({ athleteId: 'a', role: 'coach', isSuperUser: false }, t)).toBe(false);
    expect(mayToggle({ athleteId: 'a', role: 'runner', roles: ['runner', 'academy_manager'], isSuperUser: false }, t)).toBe(false);
    expect(mayToggle({ athleteId: 'a', role: 'admin', isSuperUser: false }, t)).toBe(true);
  });

  it('is never kept by a browser, and writes nothing', async () => {
    expect((await get()).cache).toBe('private, no-store');
    expect(db.log.every((q) => q.op === 'select')).toBe(true);
  });
});

describe('what is in it', () => {
  it('has nobody under 21, nobody who left, and no mail or phone', async () => {
    const text = JSON.stringify((await get()).body);
    for (const id of [ids.youth, ids.u21, ids.youthStaff, ids.left, ids.t5]) expect(text).not.toContain(id);
    for (const word of ['Young', 'Teen', 'Left', '@', '050-']) expect(text).not.toContain(word);
  });

  it('lists whoever has a role or was given something, by role and then by name', async () => {
    expect((await map()).people.map((p) => p.name)).toEqual(['Admin', 'Boss', 'Manager', 'Both', 'Coach', 'Mentor', 'Grant', 'Names', 'Numbers']);
  });

  it('says for each what the routes answer', async () => {
    const m = await map();
    const cells = (id: string) => { const p = who(m, id); return [p.runners, p.academy, p.pain, p.inquiries, p.content, p.numbers, p.podium]; };
    expect(cells(ids.adminApprover)).toEqual(['all', 'all', 'all', 'yes', 'all', true, true]);
    expect(cells(ids.admin)).toEqual(['all', 'all', 'all', 'none', 'some', true, true]);
    expect(cells(ids.manager)).toEqual(['all', 'all', 'academy', 'none', 'some', false, true]);
    expect(cells(ids.coach)).toEqual(['all', 'some', 'club', 'none', 'some', false, true]);
    expect(cells(ids.both)).toEqual(['all', 'own', 'club_own', 'none', 'some', false, true]);
    expect(cells(ids.academyCoach)).toEqual(['all', 'own', 'own', 'none', 'some', false, true]);
    expect(cells(ids.names)).toEqual(['none', 'none', 'none', 'names', 'none', false, false]);
    expect(cells(ids.numbers)).toEqual(['none', 'none', 'none', 'none', 'none', true, false]);
    expect(cells(ids.grant)).toEqual(['none', 'none', 'none', 'none', 'some', false, true]);
  });

  it('the pain column is the rule of the pain routes', async () => {
    const m = await map();
    for (const a of db.tables.athletes.filter((r) => who(m, r.id as string))) {
      const roles = [a.role, ...(a.extra_roles as string[])] as string[];
      const caller = { athleteId: a.id as string, isSuperUser: false, roles };
      const club = staffMaySeePain(caller, { isAcademy: false, academyCoachIds: [] });
      const academy = staffMaySeePain(caller, { isAcademy: true, academyCoachIds: [] });
      const pain = who(m, a.id as string).pain;
      expect([a.name, ['all', 'club', 'club_own'].includes(pain!), ['all', 'academy'].includes(pain!)]).toEqual([a.name, club, academy]);
    }
  });

  it("'פניות': the personal list, and who can join it", async () => {
    const { inquiries } = await map();
    expect(inquiries!.list).toEqual([{ id: ids.adminApprover, name: 'Boss', byRole: true }, { id: ids.names, name: 'Names', byRole: false }]);
    expect(inquiries!.addable).toContain(ids.coach);
    for (const id of [ids.names, ids.youth, ids.u21, ids.left, ids.review]) expect(inquiries!.addable).not.toContain(id);
  });

  it('who coaches whom: a trainee of two is at both, and a coach who left is no coach', async () => {
    const { coaching } = await map();
    expect(coaching!.coaches.map((c) => [c.name, c.trainees.map((t) => t.name)])).toEqual([['Mentor', ['Ta', 'Tb']], ['Manager', ['Tb']], ['Both', []]]);
    expect(coaching!.coaches[0].trainees[1]).toEqual({ id: ids.t2, name: 'Tb', track: 'online', also: ['Manager'] });
    expect(coaching!.noCoach).toEqual([{ id: ids.t3, name: 'Tc', track: null }, { id: ids.t4, name: 'Td', track: null }]);
    expect(coaching!.shared).toBe(1);
  });

  it('who leads each pack: the youth group and the review group are not packs here', async () => {
    const { packs } = await map();
    expect(packs!.packs.map((p) => [p.index, p.members, p.leaders])).toEqual([[1, 10, []], [2, 3, ['Lead']]]);
    expect(packs!.noPack).toBe(1);
  });

  it('academy_track_from_form: "no pack" also counts a trainee the staff put in the packs track', async () => {
    const free = (id: string) => { db.tables.athletes.find((a) => a.id === id)!.group_id = null; };
    free(ids.t1); free(ids.t3);   // t2 is online and has none already; nobody chose for t3
    expect((await map()).packs!.noPack).toBe(1);
    row('academy_track_from_form', 'club', '*');
    expect((await map()).packs!.noPack).toBe(2);
  });
});

describe('what the review of 25.12 found', () => {
  const athlete = (id: string) => db.tables.athletes.find((a) => a.id === id)!;
  const years = (n: number) => { const d = new Date(Date.now() + 2 * 3_600_000); return `${d.getUTCFullYear() - n}-01-01`; };
  const add = (name: string, more: Record<string, unknown> = {}) => { const id = uid(); db.tables.athletes.push({ id, coach_id: COACH_ID, name, email: `${name}@example.com`, role: 'runner', extra_roles: [], status: 'active', approved: true, group_id: ids.p1, ...more }); return id; };

  it('S1: every staff member reads the podium orders, whether the grants were read or not', async () => {
    for (const id of [ids.coach, ids.academyCoach, ids.manager]) expect(who(await map(), id).podium).toBe(true);
    broken = ['app_settings'];
    expect(who(await map(), ids.coach).podium).toBe(true);
  });

  it('S3: a coach whose only trainee is not shown is still a coach of trainees', async () => {
    const before = who(await map(), ids.coach);
    expect([before.academy, before.pain]).toEqual(['some', 'club']);
    athlete(ids.u21).academy_coach_id = ids.coach;
    const m = await map();
    const p = who(m, ids.coach);
    expect([p.academy, p.pain, p.alerts! - before.alerts!]).toEqual(['own', 'club_own', 1]); // and a question to the coach reaches them
    expect(m.coaching!.coaches.some((c) => c.id === ids.coach)).toBe(false);
    expect(JSON.stringify(m)).not.toContain('Teen');
  });

  it('S4: staff who are only in the old list are in the table, once, with no mail', async () => {
    db.tables.coaches.push({ id: uid(), name: 'Veteran', email: 'veteran@example.com', role: 'coach' }, { id: uid(), name: 'Veteran', email: 'Veteran@example.com', role: 'coach' },
      { id: uid(), name: 'Same', email: 'coach@example.com', role: 'coach' }, { id: COACH_ID, name: 'Club', email: 'coach@madregot.local', role: null });
    const m = await map();
    const found = m.people.filter((p) => ['Veteran', 'Same', 'Club'].includes(p.name));
    expect(found.map((p) => [p.name, p.roles, p.runners, p.academy, p.pain, p.podium, p.inquiries, p.alerts])).toEqual([['Veteran', ['coach'], 'all', 'some', 'club', true, 'none', 0]]);
    expect(m.complete).toBe(true);
    expect(JSON.stringify(m)).not.toContain('@');
    broken = ['coaches'];
    expect((await map()).complete).toBe(false);
  });

  it('S5: under 21 by birth date or by the form is in no list and no count', async () => {
    const before = await map();
    const byDate = add('Sprout', { birth_date: years(17), is_academy: true });
    const byForm = add('Formed', { email: 'Formed@Example.com', is_academy: true, academy_coach_id: ids.academyCoach });
    const coach = add('Junior', { birth_date: years(20), role: 'coach' });
    db.tables.u21_registrations.push({ id: uid(), email: 'formed@example.com' });
    db.tables.pack_leaders.push({ pack_id: ids.p1, athlete_id: byDate });
    row('inquiries_access', 'athlete', coach);
    const m = await map();
    const text = JSON.stringify(m);
    for (const hidden of [byDate, byForm, coach, 'Sprout', 'Formed', 'Junior']) expect(text).not.toContain(hidden);
    expect(m.packs!.packs[0].members).toBe(before.packs!.packs[0].members);
    expect(m.coaching!.coaches[0].trainees.length).toBe(before.coaching!.coaches[0].trainees.length);
    athlete(byDate).birth_date = years(22);
    expect((await map()).coaching!.noCoach.map((t) => t.name)).toContain('Sprout');
  });

  it('S5: the forms were not read: no map', async () => {
    broken = ['u21_registrations'];
    expect((await get()).status).toBe(500);
  });

  it('1: a coach or a leader who is not shown is said, and not as "none"', async () => {
    const quiet = add('Quiet', { is_academy: true, academy_coach_id: ids.youthStaff });
    db.tables.pack_leaders.push({ pack_id: ids.p1, athlete_id: ids.left });
    const m = await map();
    expect(m.coaching!.notShown).toEqual([{ id: quiet, name: 'Quiet', track: null }]);
    expect(m.coaching!.noCoach.map((t) => t.name)).toEqual(['Tc', 'Td']);
    expect(m.packs!.packs.map((p) => [p.leaders, p.moreLeaders])).toEqual([[[], true], [['Lead'], true]]);
    db.tables.pack_leaders.length = 0;
    expect((await map()).packs!.packs.map((p) => p.moreLeaders)).toEqual([false, false]);
  });

  it('2: a group beside packs 1-3 with somebody under 21, or with nobody, is not named', async () => {
    const other = uid(), empty = uid();
    db.tables.groups.push({ id: other, coach_id: COACH_ID, name: 'Morning' }, { id: empty, coach_id: COACH_ID, name: 'Empty' });
    add('Adult', { group_id: ids.py }); add('Early', { group_id: other });
    expect((await map()).packs!.packs.map((p) => p.name)).toEqual(['Group 1', 'Group 2', 'Morning']);
  });

  it('a leader with something of their own reads their pack, and not "no runners"', async () => {
    row('inquiries_access', 'athlete', ids.lead);
    const m = await map();
    expect([who(m, ids.lead).runners, who(m, ids.names).runners]).toEqual(['some', 'none']);
    broken = ['pack_leaders'];
    const lost = await map();
    expect([who(lost, ids.lead).runners, who(lost, ids.coach).runners]).toEqual([null, 'all']);
  });
});

describe('pain answers of a pack, for its leader (pain_answers_to_leaders)', () => {
  const PAIN = 'pain_answers_to_leaders';
  const opened = (scope: string, id: string, enabled = true) => { row(PAIN, scope, id, enabled); db.tables.feature_enablements.at(-1)!.set_at = '2026-12-25T10:00:00Z'; };
  const lead = (athlete_id: string, pack_id = ids.p2) => db.tables.pack_leaders.push({ pack_id, athlete_id });
  const pain = async (id: string) => who(await map(), id)?.pain;

  it('off: a leader is not in the table, and nobody has it', async () => {
    lead(ids.manager); lead(ids.academyCoach);
    expect([await pain(ids.lead), await pain(ids.manager), await pain(ids.academyCoach)]).toEqual([undefined, 'academy', 'own']);
    opened('athlete', ids.lead, false);
    expect(await pain(ids.lead)).toBeUndefined();
  });

  it('on for the club: each leader their own pack, beside what the role gives; no leader under 21', async () => {
    lead(ids.manager); lead(ids.academyCoach); lead(ids.coach);
    opened('club', '*');
    const m = await map();
    const of = (id: string) => who(m, id)?.pain;
    expect([of(ids.lead), of(ids.manager), of(ids.academyCoach), of(ids.coach), of(ids.admin)]).toEqual(['pack', 'academy_and_pack', 'own_and_pack', 'club', 'all']);
    expect(of(ids.numbers)).toBe('none'); // leads nothing
    expect(who(m, ids.youth)).toBeUndefined();
  });

  it('on for one person, and off for one person while the club is on', async () => {
    lead(ids.grant);
    opened('athlete', ids.lead);
    expect([await pain(ids.lead), await pain(ids.grant)]).toEqual(['pack', 'none']);
    opened('club', '*'); opened('athlete', ids.grant, false);
    expect([await pain(ids.lead), await pain(ids.grant)]).toEqual(['pack', 'none']);
  });

  it('a leader on a break reads nothing, as on the route', async () => {
    opened('club', '*');
    db.tables.athletes.find((a) => a.id === ids.lead)!.availability = 'paused';
    expect(await pain(ids.lead)).toBeUndefined();
  });

  it('the switch was not read: not known for a leader, and nothing changes for the others', async () => {
    lead(ids.grant);
    brokenFeature = PAIN;
    const m = await map();
    expect([who(m, ids.lead).pain, who(m, ids.grant).pain, who(m, ids.names).pain, who(m, ids.coach).pain]).toEqual([null, null, 'none', 'club']);
  });

  it('who leads was not read while it is on: not known, but for who reads the club anyway', async () => {
    opened('club', '*');
    broken = ['pack_leaders'];
    const m = await map();
    expect([who(m, ids.names).pain, who(m, ids.manager).pain, who(m, ids.coach).pain, who(m, ids.admin).pain]).toEqual([null, null, 'club', 'all']);
  });
});

describe('alerts', () => {
  it('nothing is set = the admins; what is set decides; the four with a rule of their own keep it', async () => {
    const before = await map();
    expect(who(before, ids.coach).alerts).toBe(1); // pain of the club's runners
    db.tables.notification_routing.push(
      { kind: 'problem_report', role: 'coach', enabled: true }, { kind: 'pain_report', role: 'coach', enabled: false }, { kind: 'pain_report', role: 'admin', enabled: false },
      { kind: 'signup_request', role: 'admin', enabled: true },
    );
    const m = await map();
    expect(who(m, ids.coach).alerts).toBe(1); // the problem report; pain is set to nobody
    expect(who(m, ids.adminApprover).alerts! - who(m, ids.admin).alerts!).toBe(1); // a request to join goes to who can approve it
    expect(who(m, ids.manager).alerts).toBe(2); // a new applicant and a question to the coach
    expect(who(m, ids.names).alerts).toBe(0);
  });
});

describe("alerts by every role (`routed_alerts_all_roles`): the map says what the senders do", () => {
  const set = () => db.tables.notification_routing.push(
    { kind: 'problem_report', role: 'academy_coach', enabled: true }, { kind: 'sync_stalled', role: 'academy_manager', enabled: true },
    { kind: 'signup_request', role: 'academy_coach', enabled: true },
  );
  const counts = (m: AccessMap) => Object.fromEntries(m.people.map((p) => [p.id, p.alerts]));
  const sent = async (kind: string) => {
    const { recipientsForKind } = await import('@/lib/notifications/routing');
    return (await recipientsForKind(kind, db.client as never)) ?? [];
  };

  it('on: a role beside the main one counts, and so does the manager; each as the sender finds them', async () => {
    set();
    const off = counts(await map());
    expect(await sent('problem_report')).not.toContain(ids.both);
    row('routed_alerts_all_roles', 'club', '*');
    const on = counts(await map());
    expect(await sent('problem_report')).toEqual(expect.arrayContaining([ids.academyCoach, ids.both]));
    expect(await sent('sync_stalled')).toEqual([ids.manager]);
    expect(on[ids.both]! - off[ids.both]!).toBe(2); // a problem report and a request to join
    expect(on[ids.manager]! - off[ids.manager]!).toBe(1);
    expect(on[ids.academyCoach]).toBe(off[ids.academyCoach]); // by the main role, already
    expect(on[ids.coach]).toBe(off[ids.coach]);
    // Set to a manager alone it is not "not set" any more, so not the admins.
    expect(on[ids.admin]! - off[ids.admin]!).toBe(-1);
  });

  it('a kind that is not set stays with the admins', async () => {
    const off = counts(await map());
    row('routed_alerts_all_roles', 'club', '*');
    expect(counts(await map())).toEqual(off);
  });

  it('a request to join goes to who approves, also when that is by a role beside the main one', async () => {
    set(); row('routed_alerts_all_roles', 'club', '*');
    const before = counts(await map());
    db.tables.athletes.find((a) => a.id === ids.both)!.is_approver = true;
    const after = counts(await map());
    expect([after[ids.both], after[ids.academyCoach]! - before[ids.academyCoach]!]).toEqual([before[ids.both], -1]);
  });

  it.each([['off', false, 'club', '*'], ['on for one person only', true, 'athlete', 'both']])('%s: nothing changes', async (_n, enabled, scope, id) => {
    set();
    const off = counts(await map());
    row('routed_alerts_all_roles', scope as string, id === 'both' ? ids.both : (id as string), enabled as boolean);
    expect(counts(await map())).toEqual(off);
  });

  it('the switch not read: the column is not known', async () => {
    brokenFeature = 'routed_alerts_all_roles';
    expect(new Set(Object.values(counts(await map())))).toEqual(new Set([null]));
  });
});

describe('not read is never "nobody"', () => {
  it.each<[string, (m: AccessMap) => unknown[]]>([
    ['notification_routing', (m: AccessMap) => m.people.map((p) => p.alerts)],
    ['academy_trainee_coaches', (m: AccessMap) => [m.coaching, who(m, ids.coach).academy, who(m, ids.coach).pain, ...m.people.map((p) => p.alerts)]],
    ['groups', (m: AccessMap) => [m.packs]],
    ['pack_leaders', (m: AccessMap) => [m.packs]],
    ['app_settings', (m: AccessMap) => [...m.people.flatMap((p) => [p.content, p.numbers]), who(m, ids.names).podium]],
  ])('%s', async (table, parts) => {
    broken = [table];
    const r = await get();
    expect(r.status).toBe(200);
    expect(new Set<unknown>(parts(r.body))).toEqual(new Set<unknown>([null]));
    expect(who(r.body, ids.admin).runners).toBe('all');
  });

  it("the list of 'פניות': its column and its page, and nothing else", async () => {
    brokenFeature = 'inquiries_access';
    const { status, body } = await get();
    expect([status, body.inquiries]).toEqual([200, null]);
    expect(new Set(body.people.map((p: MapPerson) => p.inquiries))).toEqual(new Set([null]));
    expect(who(body, ids.admin).pain).toBe('all');
  });

  it('the list of people itself: no map at all', async () => {
    broken = ['athletes'];
    expect((await get()).status).toBeGreaterThanOrEqual(404);
  });
});
