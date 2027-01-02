import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { serializeWatchWorkout } from '@/lib/watch/serialize';

/** Item 160: the real routes on an in-memory club, by role. The sends themselves are stood in for. */
type Row = Record<string, any>;
vi.setConfig({ testTimeout: 30_000 });
let db: ReturnType<typeof createMemoryDb>;
const h = vi.hoisted(() => ({ user: {} as Record<string, any>, broken: '' as string, after: [] as Array<() => unknown>, push: [] as any[], sends: [] as any[], fail: false, own: [] as string[] }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: h.user }) }));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<object>()), readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (f: () => unknown) => { h.after.push(f); } }));
vi.mock('@/lib/group-chat/server', () => ({ syncGroupChats: async () => {} }));
vi.mock('@/lib/push', async (orig) => ({ ...(await orig<object>()), notifyAthlete: async (p: unknown) => { h.push.push(p); } }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<object>()), israelToday: () => '2026-12-28' }));
vi.mock('@/lib/garmin/push-week', async (orig) => ({ ...(await orig<object>()), personalDeliveryDays: async () => new Set(h.own) }));
vi.mock('@/lib/watch', async (orig) => ({
  ...(await orig<object>()), resolveWatchProvider: () => 'garmin', appleCandidates: async () => new Set(),
  deliverWeek: async (_p: string, o: Row) => {
    h.sends.push(o.plannedWorkouts.map((w: Row) => w.dayOfWeek));
    if (h.fail) return { status: 'failed' };
    for (const w of o.plannedWorkouts) replace(o.athlete.id, w.dayOfWeek, '2099-01-01T00:00:00Z', garminOf(w));
    return { status: 'success', sentDates: o.plannedWorkouts.map((w: Row) => day(w.dayOfWeek)) };
  },
}));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [G1, G2, G3] = [901, 902, 903].map(id); const [B4, B5, B9] = [804, 805, 809].map(id);
const [MEMBER, TRAINEE, YOUNG, NOAGE, LOOSE, OTHERS, HURT, HURTYOUNG, CLOSED] = Array.from({ length: 9 }, (_, i) => id(i + 1));
const ME = id(50);
const day = (d: number) => `2026-12-${27 + d}`;
const deliver = (who: string, d: number, at: string, workout_data: unknown = {}, more: Row = {}) => db.tables.workout_deliveries.push({ id: uid(), athlete_id: who, workout_date: day(d), workout_key: `day-${d}`, status: 'success', created_at: at, plan_id: 'p1', workout_data, ...more });
/** As a send that took the earlier copy off. */
const replace = (...a: Parameters<typeof deliver>) => {
  const rows = db.tables.workout_deliveries; const i = rows.findIndex((r) => r.athlete_id === a[0] && r.workout_date === day(a[1]));
  if (i >= 0) rows.splice(i, 1);
  deliver(...a);
};
const who = (...roles: string[]) => ({ athleteId: ME, email: 'me@example.test', role: roles[0], roles, isStaff: true, isSuperUser: false, canApprove: false });
const ROLES: Record<string, Row> = {
  admin: who('admin'), 'club coach': who('coach'), 'academy manager': who('runner', 'academy_manager'), 'academy coach': who('academy_coach'),
  runner: { ...who('runner'), isStaff: false }, 'pack leader': { ...who('runner'), isStaff: false },
};
const as = (role: string, more: Row = {}) => { h.user = { ...ROLES[role], ...more }; };
const turn = (feature: string, enabled = true) => {
  const rows = db.tables.feature_enablements.filter((r) => r.feature !== feature);
  db.tables.feature_enablements.splice(0, 99, ...rows, { feature, enabled, scope_type: 'club', scope_id: '*' });
};
const garminOf = (w: Row) => convertToGarminWorkout(w as never, {}, { paceTarget: false });
const steps = (n: number) => [{ type: 'run', durationType: 'time', durationValue: n * 60 }];
const GOALS = ['kind', 'target_id', 'version', 'goal', 'set_by', 'created_at'];

function make(goals = true) {
  db = createMemoryDb({
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
      athletes: ['id', 'coach_id', 'name', 'email', 'phone', 'group_id', 'status', 'approved', 'is_academy', 'pending_group_id', 'pending_group_from', 'role', 'extra_roles', 'is_super_user', 'is_youth', 'is_test_account',
        'birth_date', 'onboarding_status', 'created_at', 'garmin_auth', 'has_garmin', 'academy_coach_id', 'academy_band_id', 'availability', 'availability_set_by', 'availability_since', 'academy_pause_reason'],
      academy_bands: ['id', 'band_number', 'name', 'goal', 'pace_profile', 'active'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      academy_tests: ['athlete_id', 'status'], app_settings: ['key', 'value'], coaches: ['id', 'email'], signup_requests: ['id', 'email', 'status', 'athlete_id'],
      weekly_plans: ['id', 'coach_id', 'week_start_date', 'athlete_id', 'status', 'parsed_workouts'],
      workout_deliveries: ['id', 'athlete_id', 'workout_date', 'workout_key', 'status', 'created_at', 'plan_id', 'workout_data', 'provider', 'superseded_at'],
      athlete_group_moves: ['id', 'athlete_id', 'from_group_id', 'to_group_id', 'from_date', 'moved_by_athlete_id', 'moved_by_email', 'reason', 'created_at'],
      ...(goals ? { pack_staff_goals: GOALS } : {}),
    },
    unique: { pack_staff_goals: [['kind', 'target_id', 'version']] },
    fail: (q) => (h.broken && (q.table === h.broken || h.broken === 'people' && q.table === 'athletes' && JSON.stringify(q.columns ?? '').includes('academy_band_id')) ? { code: '57014', message: 'canceled' } : null),
  });
  [[G1, 'Group 1', 1], [G2, 'Group 2', 2], [G3, 'Group 3', 3]].forEach(([gid, name, n]) => db.tables.groups.push({ id: gid, coach_id: COACH_ID, name, created_at: `2026-01-0${n}`, pace_profile: { marathonGoal: `SUB 2:${n}0`, description: 'not this line' } }));
  [[B4, 4, true], [B5, 5, true], [B9, 9, false]].forEach(([bid, n, active]) => db.tables.academy_bands.push({ id: bid, band_number: n, name: `דבוקה ${n}`, goal: `goal ${n}`, pace_profile: {}, active }));
  const person = (pid: string, o: Row = {}) => db.tables.athletes.push({
    id: pid, coach_id: COACH_ID, name: `p${Number(pid.slice(-3))}`, email: 'secret@example.test', phone: 'tel-1', status: 'active', approved: true, is_academy: false, group_id: G1, role: 'runner', extra_roles: [],
    birth_date: '1980-01-01', is_youth: false, academy_coach_id: null, academy_band_id: null, availability: null, pending_group_id: null, garmin_auth: 'x', ...o,
  });
  person(MEMBER); person(TRAINEE, { is_academy: true, group_id: G3, academy_band_id: B4, academy_coach_id: ME }); person(YOUNG, { birth_date: '2010-01-01' }); person(NOAGE, { birth_date: null });
  person(LOOSE, { group_id: null }); person(OTHERS, { is_academy: true, group_id: null }); person(HURT, { group_id: G2, availability: 'injured' });
  person(HURTYOUNG, { group_id: G2, availability: 'injured', birth_date: '2010-01-01' }); person(CLOSED, { is_academy: true, group_id: null, academy_band_id: B9 }); person(ME, { group_id: null, name: 'me' });
  db.client.rpc = async (_f: string, a: Row) => {
    const p = row(a.p_athlete_id); const from = p.group_id;
    db.tables.athlete_group_moves.push({ id: uid(), athlete_id: p.id, from_group_id: from, to_group_id: a.p_to_group_id, from_date: a.p_from_date, reason: a.p_reason, created_at: '2026-12-28T10:00:00Z' });
    p.group_id = a.p_to_group_id;
    return { data: { status: 'moved', from_group_id: from, to_group_id: a.p_to_group_id, move_id: 'mv' }, error: null };
  };
}
const row = (pid: string) => db.tables.athletes.find((r) => r.id === pid)!;
beforeEach(() => { Object.assign(h, { broken: '', after: [], push: [], sends: [], fail: false, own: [] }); vi.resetModules(); make(); turn('packs_both'); });

const call = async (path: '' | '/goal' | '/watch' | 'move', method: string, body?: unknown, q = '') => {
  const mod: any = await (path === '' ? import('@/app/api/admin/packs-both/route') : path === '/goal' ? import('@/app/api/admin/packs-both/goal/route')
    : path === '/watch' ? import('@/app/api/admin/packs-both/watch/route') : import('@/app/api/admin/pack-move/route'));
  const res: Response = await mod[method](new Request(`http://x/api${q}`, { method, headers: { authorization: 'Bearer t' }, ...(body ? { body: JSON.stringify(body) } : {}) }));
  return { status: res.status, body: await res.json() as Row };
};
const names = (l: Row[]) => l.map((p) => p.name);
const goal = (o: Row) => call('/goal', 'PUT', { kind: 'pack', id: G1, goal: 'a line', version: 0, ...o });

describe('the list', () => {
  it('off: 404 for everybody on staff, on every route, and a move that would be silent does not happen', async () => {
    turn('packs_both', false);
    for (const role of ['admin', 'club coach', 'academy manager', 'academy coach']) {
      as(role);
      expect([(await call('', 'GET')).status, (await goal({})).status, (await call('/watch', 'POST', { athleteId: MEMBER })).status]).toEqual([404, 404, 404]);
    }
    as('admin');
    expect(await call('move', 'POST', { athleteId: MEMBER, toGroupId: G2, tellRunner: false })).toMatchObject({ status: 409, body: { code: 'tell_choice_off' } });
    expect(row(MEMBER).group_id).toBe(G1);
  });

  it('an admin: both, with everybody by name, and nothing of an address or an age', async () => {
    as('admin');
    const { status, body } = await call('', 'GET');
    expect(status).toBe(200);
    expect(body.goals).toBe('ready');
    expect(body.club.packs.map((p: Row) => [p.n, p.count, p.notShown, p.marathonGoal, p.goal, p.goalVersion])).toEqual([[1, 3, 0, 'SUB 2:10', null, 0], [2, 2, 0, 'SUB 2:20', null, 0], [3, 1, 0, 'SUB 2:30', null, 0]]);
    expect(body.club.noPack.count).toBe(4);
    expect(body.club.total).toBe(10);
    expect(body.club.may).toEqual({ move: true, outAndIn: true, goal: true });
    expect(names(body.club.injured.people)).toEqual(['p7']);
    expect(body.academy.bands.map((b: Row) => [b.bandNumber, b.meaning])).toEqual([[4, 'goal 4'], [5, 'goal 5']]);
    expect(body.academy.members.find((m: Row) => m.athleteId === CLOSED)).toMatchObject({ band: null, inactiveBand: { bandNumber: 9 } });
    expect(JSON.stringify(body)).not.toMatch(/secret@|tel-1|1980|2010|not this line/);
  });

  it('an academy manager: only the surely 21 by name, no way out of every pack, and nobody injured of the club', async () => {
    as('academy manager');
    const { body } = await call('', 'GET');
    expect(names(body.club.packs[0].people)).toEqual(['p1']);
    expect(body.club.packs[0]).toMatchObject({ count: 3, notShown: 2 });
    expect(body.club.may).toEqual({ move: true, outAndIn: false, goal: true });
    expect(body.club).not.toHaveProperty('injured');
    turn('academy_sees_club_injured');
    const on = (await call('', 'GET')).body;
    expect(on.club.injured).toEqual({ people: [{ name: 'p7' }] });
    expect(JSON.stringify(on)).not.toContain('p8');
    h.broken = 'academy_tests';
    expect((await call('', 'GET')).body.academy.members[0]).not.toHaveProperty('hasTest');
  });

  it('and with that right closed: numbers alone, also when the injured switch is on', async () => {
    turn('academy_manages_club_packs', false); turn('academy_sees_club_injured'); as('academy manager');
    const { club } = (await call('', 'GET')).body;
    expect(club.names).toBe(false);
    expect(club.packs.map((p: Row) => p.count)).toEqual([3, 2, 1]);
    for (const k of ['noPack', 'injured']) expect(club).not.toHaveProperty(k);
    for (const k of ['people', 'goal', 'notShown']) expect(club.packs[0]).not.toHaveProperty(k);
    expect((await goal({})).status).toBe(403);
  });

  it('a club coach has the club alone, an academy coach the whole academy with their own marked, a runner nothing', async () => {
    db.tables.athletes.push({ ...row(LOOSE), id: id(60), name: 'coach' }); as('club coach', { athleteId: id(60) });
    expect((await call('', 'GET')).body).toMatchObject({ academy: null, club: { names: true } });
    as('academy coach');
    const mine = (await call('', 'GET')).body;
    expect(mine.club).toBeNull();
    expect(mine.academy).toMatchObject({ scope: 'academy', may: { move: true, goal: false } });
    expect(names(mine.academy.members.filter((m: any) => m.mine))).toEqual(['p2']);
    expect(mine.academy.members.length).toBeGreaterThan(1);
    expect(mine.academy.may).not.toHaveProperty('coach');
    expect(JSON.stringify(mine.academy.members)).not.toMatch(/email|phone|birth/);
    for (const role of ['runner', 'pack leader']) { as(role); expect((await call('', 'GET')).status).toBe(403); }
  });

  it('a trainee\'s injury follows the rule that is there', async () => {
    row(TRAINEE).availability = 'injured'; as('academy manager');
    expect((await call('', 'GET')).body.academy).not.toHaveProperty('injured');
    turn('injury_staff_only');
    expect((await call('', 'GET')).body.academy.injured).toEqual({ people: [{ name: 'p2' }] });
    row(TRAINEE).birth_date = null;
    expect((await call('', 'GET')).body.academy.injured).toEqual({ people: [] });
  });

  it('one part not read says so and the other stands; the people not read is an error', async () => {
    as('admin');
    h.broken = 'academy_bands';
    expect((await call('', 'GET')).body).toMatchObject({ academy: { unread: true }, club: { total: 10 } });
    h.broken = 'groups';
    expect((await call('', 'GET')).body).toMatchObject({ club: { unread: true } });
    h.broken = 'people';
    expect((await call('', 'GET')).status).toBe(500);
  });
});

describe('the goal', () => {
  it('one row for each change; the same again adds none; over somebody else\'s it is not saved', async () => {
    as('academy manager');
    expect(await goal({ goal: '  a \n line ' })).toEqual({ status: 200, body: { ok: true, goal: 'a line', version: 1 } });
    expect((await goal({})).body).toMatchObject({ ok: true, version: 1 });
    expect(await goal({ goal: 'mine' })).toMatchObject({ status: 409, body: { code: 'goal_changed', goal: 'a line', version: 1 } });
    expect((await goal({ goal: null, version: 1 })).body).toMatchObject({ goal: null, version: 2 });
    expect(db.tables.pack_staff_goals.map((r) => [r.version, r.goal, r.set_by])).toEqual([[1, 'a line', ME], [2, null, ME]]);
    expect(db.tables.groups[0].pace_profile).toEqual({ marathonGoal: 'SUB 2:10', description: 'not this line' });
  });

  it('who: a pack takes whoever manages it, a level whoever runs the academy', async () => {
    const level = { kind: 'level', id: B4 };
    const both: Record<string, [number, number]> = { admin: [200, 200], 'club coach': [200, 403], 'academy manager': [200, 200], 'academy coach': [403, 403], runner: [403, 403] };
    for (const [role, want] of Object.entries(both)) {
      make(); turn('packs_both'); as(role);
      expect([(await goal({})).status, (await goal(level)).status], role).toEqual(want);
    }
    as('admin', { viewingAsBy: 'x' });
    expect((await goal({})).status).toBe(403);
    as('admin');
    expect((await goal({ kind: 'level', id: B9 })).status).toBe(404);
    expect((await goal({ id: B4 })).status).toBe(404);
    expect((await goal({ goal: 'x'.repeat(121) })).status).toBe(400);
    expect((await goal({ goal: 5 })).status).toBe(400);
  });

  it('no table: the list says so, has no goal, and nothing is saved; not read is not "none"', async () => {
    make(false); turn('packs_both'); as('admin');
    const { body } = await call('', 'GET');
    expect(body.goals).toBe('none');
    expect(body.club.packs[0]).not.toHaveProperty('goal');
    expect(await goal({})).toMatchObject({ status: 409, body: { code: 'goal_no_table' } });
    make(); turn('packs_both'); h.broken = 'pack_staff_goals';
    expect((await call('', 'GET')).body.goals).toBe('unread');
    expect((await goal({})).status).toBe(500);
  });
});

describe('a move', () => {
  const run = async () => { for (const f of h.after.splice(0)) await f(); };
  const run1 = (d: number, n: number): Row => ({ dayOfWeek: d, name: 'w', workoutKey: `day-${d}`, steps: steps(n) });
  const copy = (n: number, days = [2, 4]) => ({ workouts: days.map((d) => run1(d, n)) });
  const week = () => {
    db.tables.weekly_plans.push({ id: 'p1', coach_id: COACH_ID, week_start_date: '2026-12-27', athlete_id: null, status: 'pushed', parsed_workouts: { group1: copy(10), group2: copy(20), group3: copy(30) } });
    for (const d of [2, 4]) deliver(MEMBER, d, '2026-12-27T08:00:00Z', garminOf(run1(d, 10)));
  };

  it('writes to the runner as before, and not when the coach asked it not to', async () => {
    as('admin');
    expect((await call('move', 'POST', { athleteId: MEMBER, toGroupId: G2, dryRun: true })).body.notifiesRunner).toBe(true);
    await call('move', 'POST', { athleteId: MEMBER, toGroupId: G2 }); await run();
    expect(h.push).toHaveLength(1);
    expect((await call('move', 'POST', { athleteId: MEMBER, toGroupId: G3, dryRun: true, tellRunner: false })).body.notifiesRunner).toBe(false);
    expect((await call('move', 'POST', { athleteId: MEMBER, toGroupId: G3, tellRunner: false })).body).toMatchObject({ moved: true, notifiesRunner: false });
    await run();
    expect(h.push).toHaveLength(1);
    expect((await call('move', 'POST', { athleteId: MEMBER, toGroupId: G2, tellRunner: 'no' })).status).toBe(400);
  });

  it('what the watch still has of the old pack is told, and sent again: those days, once', async () => {
    as('admin'); week(); h.fail = true;
    const behind = async () => (await call('/watch', 'GET', undefined, `?athleteId=${MEMBER}`)).body;
    const right = { behind: [], notUpdated: [], known: true };
    expect(await behind()).toEqual(right);
    await call('move', 'POST', { athleteId: MEMBER, toGroupId: G2 }); await run();
    expect(await behind()).toEqual({ ...right, behind: [2, 4] });
    expect((await call('/watch', 'POST', { athleteId: MEMBER })).body).toEqual({ ...right, sent: [], behind: [2, 4] });
    h.fail = false; replace(MEMBER, 2, '2026-12-28T11:00:00Z', garminOf(run1(2, 20))); h.sends = [];
    expect((await call('/watch', 'POST', { athleteId: MEMBER })).body).toEqual({ ...right, sent: [4] });
    expect((await call('/watch', 'POST', { athleteId: MEMBER })).body).toEqual({ ...right, sent: [] });
    expect(h.sends).toEqual([[4]]);
    expect(h.push).toHaveLength(1);
    h.broken = 'workout_deliveries';
    expect((await call('/watch', 'GET', undefined, `?athleteId=${MEMBER}`)).status).toBe(503);
  });

  describe('the watch is never said to be right when that is not known', () => {
    const ask = async () => (await call('/watch', 'GET', undefined, `?athleteId=${MEMBER}`)).body;
    const plan = () => db.tables.weekly_plans[0].parsed_workouts as Row;
    const first = () => db.tables.workout_deliveries[0];
    const movedAt = (from: string, to: string, at: string) => db.tables.athlete_group_moves.push({ id: uid(), athlete_id: MEMBER, from_group_id: from, to_group_id: to, from_date: at.slice(0, 10), created_at: at });
    beforeEach(() => { as('admin'); week(); row(MEMBER).group_id = G2; });

    it('a move with no row of it: told by the workout itself', async () => {
      expect(await ask()).toEqual({ behind: [2, 4], notUpdated: [], known: true });
      expect((await call('/watch', 'POST', { athleteId: MEMBER })).body).toEqual({ sent: [2, 4], behind: [], notUpdated: [], known: true });
    });
    it('the same on an Apple watch', async () => {
      for (const r of db.tables.workout_deliveries) r.workout_data = serializeWatchWorkout(run1(r.workout_date === day(2) ? 2 : 4, r.workout_date === day(2) ? 20 : 10) as never);
      expect(await ask()).toEqual({ behind: [4], notUpdated: [], known: true });
    });
    it('no row, and a workout that is of no pack: not known', async () => {
      first().workout_data = {};
      expect(await ask()).toEqual({ behind: [4], notUpdated: [], known: false });
      first().workout_data = garminOf(run1(2, 77));
      expect(await ask()).toMatchObject({ known: false });
    });
    it('a move of last week, after this week was sent: told by its time', async () => {
      for (const r of db.tables.workout_deliveries) Object.assign(r, { workout_data: {}, created_at: '2026-12-25T08:00:00Z' });
      movedAt(G1, G2, '2026-12-26T09:00:00Z');
      expect(await ask()).toEqual({ behind: [2, 4], notUpdated: [], known: true });
    });
    it('sent after the undo by the send of the move before it: the workout says it, not the time', async () => {
      row(MEMBER).group_id = G1;
      movedAt(G1, G2, '2026-12-28T09:00:00Z'); movedAt(G2, G1, '2026-12-28T09:00:05Z');
      Object.assign(first(), { workout_data: garminOf(run1(2, 20)), created_at: '2026-12-28T09:00:09Z' });
      expect(await ask()).toEqual({ behind: [2], notUpdated: [], known: true });
    });
    it('a day the new pack does not run, and one that only it runs: told, and not sent', async () => {
      plan().group2 = copy(10, [2, 5]);
      expect(await ask()).toEqual({ behind: [], notUpdated: [4, 5], known: true });
      expect((await call('/watch', 'POST', { athleteId: MEMBER })).body).toEqual({ sent: [], behind: [], notUpdated: [4, 5], known: true });
      expect(h.sends).toEqual([]);
    });
    it('a send that has not ended: not known yet', async () => {
      row(MEMBER).group_id = G1;
      expect(await ask()).toEqual({ behind: [], notUpdated: [], known: true });
      deliver(MEMBER, 2, '2026-12-28T09:00:00Z', garminOf(run1(2, 20)), { status: 'pending' });
      expect(await ask()).toEqual({ behind: [], notUpdated: [], known: false });
    });
    it('the same workout for every pack is right, whatever can be read of it', async () => {
      Object.assign(plan(), { group2: copy(10), group3: copy(10) }); first().workout_data = {};
      expect(await ask()).toEqual({ behind: [], notUpdated: [], known: true });
    });
    it('a day that never arrived, though every pack runs it: not known', async () => {
      row(MEMBER).group_id = G1;
      db.tables.workout_deliveries.pop();
      expect(await ask()).toEqual({ behind: [], notUpdated: [], known: false });
      db.tables.workout_deliveries.pop(); // nothing on the watch at all
      expect(await ask()).toEqual({ behind: [], notUpdated: [], known: false });
      plan().group1 = { workouts: [{ ...run1(4, 1), steps: [] }] }; // a rest day needs nothing
      expect(await ask()).toEqual({ behind: [], notUpdated: [], known: true });
    });
    it('the same in a week that is one for everybody', async () => {
      db.tables.weekly_plans[0].parsed_workouts = copy(10);
      expect(await ask()).toEqual({ behind: [], notUpdated: [], known: true });
      db.tables.workout_deliveries.pop();
      expect(await ask()).toMatchObject({ known: false });
    });
    it('a day with a workout of their own is not missing', async () => {
      row(MEMBER).group_id = G1; db.tables.workout_deliveries.pop(); h.own = [day(4)];
      expect(await ask()).toEqual({ behind: [], notUpdated: [], known: true });
    });
    it('two copies of one session on Garmin: not known', async () => {
      deliver(MEMBER, 2, '2026-12-28T09:00:00Z', garminOf(run1(2, 20))); replace(MEMBER, 4, '2026-12-28T09:00:00Z', garminOf(run1(4, 20)));
      expect(await ask()).toEqual({ behind: [], notUpdated: [], known: false });
    });
    it('an Apple row that was replaced is not looked at, whatever its key was', async () => {
      row(MEMBER).group_id = G1;
      for (const r of db.tables.workout_deliveries) Object.assign(r, { provider: 'apple', workout_data: serializeWatchWorkout(run1(4, 10) as never) });
      const old = { workout_key: 'day-2-old', provider: 'apple', superseded_at: '2026-12-28T09:00:00Z' };
      deliver(MEMBER, 2, '2026-12-28T08:00:00Z', {}, { ...old, status: 'pending' }); deliver(MEMBER, 2, '2026-12-28T08:00:00Z', {}, old);
      expect(await ask()).toEqual({ behind: [], notUpdated: [], known: true });
      db.tables.workout_deliveries.at(-2)!.superseded_at = null;
      expect(await ask()).toMatchObject({ known: false });
    });
    it('no week of the club, and something on the watch: not known', async () => {
      db.tables.weekly_plans.splice(0, 9);
      expect(await ask()).toEqual({ behind: [], notUpdated: [], known: false });
      db.tables.workout_deliveries.splice(0, 9);
      expect(await ask()).toEqual({ behind: [], notUpdated: [], known: true });
    });
  });

  it('for the people of this caller alone', async () => {
    as('academy manager');
    const ask = async (who: string) => (await call('/watch', 'POST', { athleteId: who })).status;
    expect([await ask(MEMBER), await ask(TRAINEE), await ask(YOUNG), await ask(NOAGE), await ask(LOOSE), await ask(id(77))]).toEqual([200, 200, 403, 403, 403, 403]);
    as('academy coach'); expect(await ask(TRAINEE)).toBe(403);
    as('admin'); expect(await ask(id(77))).toBe(404);
  });
});

it('no other file reads the goal table: a runner gets it in no answer', async () => {
  const { execSync } = await import('node:child_process');
  const files = execSync('git grep -l -E "pack_staff_goals|staff-goals|readStaffGoals" -- src').toString().trim().split('\n').filter((f) => !f.includes('__tests__'));
  expect(files.filter((f) => !['src/app/api/admin/packs-both/goal/route.ts', 'src/lib/groups/packs-both.ts', 'src/lib/groups/staff-goals.ts'].includes(f))).toEqual([]);
});
