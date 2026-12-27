// Approving a pack-change request does everything a move on the roster does, once, and a move
// that fails leaves the request open. The real after-move code runs on fixture tables; only
// the push, the watch delivery, the chat and the follows are stubbed and counted.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { israelToday, planWeekStartOf } from '@/lib/utils';

const h = vi.hoisted(() => ({
  db: null as any, caller: { athleteId: 'coach' as string | null, isStaff: true, role: 'coach' }, denied: null as Response | null,
  after: [] as Array<() => unknown>, push: vi.fn(async (_o: any) => ({})), deliver: vi.fn(async (..._a: any[]): Promise<any> => ({ status: 'success' })),
  chats: vi.fn(async (..._a: any[]) => {}), follows: vi.fn(async (..._a: any[]) => {}),
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<any>()), requireStaffCaller: async () => ({ denied: h.denied, caller: h.caller }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<any>()), requireSession: async () => ({ ok: true, user: h.caller }) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<any>()), after: (fn: () => unknown) => { h.after.push(fn); } }));
vi.mock('@/lib/push', () => ({ notifyAthlete: h.push }));
vi.mock('@/lib/watch', () => ({ appleCandidates: async () => new Set(), resolveWatchProvider: () => 'garmin', deliverWeek: h.deliver }));
vi.mock('@/lib/group-chat/server', () => ({ syncGroupChats: h.chats }));
vi.mock('@/lib/follows/club-sync', () => ({ syncClubFollows: h.follows }));

import { GET, POST } from '@/app/api/admin/group-change-requests/route';
import { PUT } from '@/app/api/athletes/route';

const today = israelToday();
const week = planWeekStartOf(today);
const dow = Math.round((Date.parse(today) - Date.parse(week)) / 86_400_000);
const plan = (minutes: number) => ({ workouts: [{ dayOfWeek: dow, name: 'x', steps: [{ type: 'interval', durationType: 'time', durationValue: minutes }] }] });

let mem: ReturnType<typeof createMemoryDb>;
const member = () => mem.tables.athletes[0];
const asked = () => mem.tables.group_change_requests[0];

beforeEach(() => {
  mem = createMemoryDb({ schema: {
    athletes: ['id', 'coach_id', 'name', 'email', 'status', 'approved', 'group_id', 'pending_group_id', 'pending_group_from', 'is_academy', 'created_at', 'garmin_auth', 'role', 'is_youth', 'extra_roles', 'is_super_user'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
    groups: ['id', 'coach_id', 'name', 'pace_profile'],
    group_change_requests: ['id', 'athlete_id', 'from_group_id', 'to_group_id', 'note', 'status', 'created_at', 'decided_at', 'decided_by'],
    athlete_pack_history: ['id', 'athlete_id', 'group_id', 'from_date', 'changed_by', 'created_at'],
    weekly_plans: ['id', 'coach_id', 'week_start_date', 'athlete_id', 'status', 'parsed_workouts'],
    workout_deliveries: ['id', 'athlete_id', 'workout_date', 'status', 'workout_key'],
  } });
  mem.tables.athletes.push({ id: 'm', coach_id: COACH_ID, name: 'M', email: 'm@example.test', status: 'active', approved: true, group_id: 'g3', pending_group_id: 'g1', pending_group_from: '2099-01-03', garmin_auth: 'x' });
  mem.tables.groups.push(
    { id: 'g1', coach_id: COACH_ID, name: 'SUB 2:30', pace_profile: { marathonGoal: 9000 } },
    { id: 'g2', coach_id: COACH_ID, name: 'SUB 2:35', pace_profile: { marathonGoal: 9300 } },
    { id: 'g3', coach_id: COACH_ID, name: 'SUB 2:45', pace_profile: { marathonGoal: 9900 } },
  );
  mem.tables.group_change_requests.push({ id: 'r', athlete_id: 'm', from_group_id: 'g3', to_group_id: 'g2', note: null, status: 'pending', created_at: '2026-12-20', decided_at: null, decided_by: null });
  mem.tables.weekly_plans.push({ id: 'p', coach_id: COACH_ID, week_start_date: week, athlete_id: null, status: 'pushed', parsed_workouts: { group1: plan(10), group2: plan(20), group3: plan(30) } });
  mem.tables.workout_deliveries.push({ id: 'd', athlete_id: 'm', workout_date: today, status: 'success' });
  h.db = mem.client;
  h.caller = { athleteId: 'coach', isStaff: true, role: 'coach' };
  h.denied = null;
  h.after.length = 0;
  for (const f of [h.push, h.deliver, h.chats, h.follows]) f.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const flush = async () => { for (const fn of h.after.splice(0)) await fn(); };
async function decide(decision: string) {
  const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ id: 'r', decision }) }));
  const out = { status: res.status, body: await res.json() };
  await flush();
  return out;
}
const history = () => mem.tables.athlete_pack_history.map((r) => [r.group_id, r.from_date, r.changed_by]);
const nothingMoved = () => {
  expect(member()).toMatchObject({ group_id: 'g3', pending_group_id: 'g1' });
  expect(history()).toEqual([]);
  expect(h.push).not.toHaveBeenCalled();
  expect(h.deliver).not.toHaveBeenCalled();
};

/** The db with one table's updates intercepted: `before` runs ahead of the write, or fails it. */
function onUpdate(table: string, before: (payload: any) => { message: string } | void) {
  h.db = { from: (t: string) => {
    const q = mem.client.from(t);
    if (t !== table) return q;
    const update = q.update.bind(q);
    q.update = (payload: any) => {
      const b = update(payload);
      const run = b.then.bind(b);
      b.then = (ok: any, bad: any) => {
        const error = before(payload);
        return error ? Promise.resolve({ data: null, error }).then(ok, bad) : run(ok, bad);
      };
      return b;
    };
    return q;
  } };
}

describe('approve', () => {
  it('leaves the same state and the same effects as a move on the roster', async () => {
    const seen = () => ({
      member: { ...member() }, history: history(), chats: h.chats.mock.calls.map((c) => c[1]), follows: h.follows.mock.calls.map((c) => c[1]),
      days: h.deliver.mock.calls.map((c) => [c[1].weekStartDate, c[1].plannedWorkouts.map((w: any) => w.dayOfWeek), c[1].notify]),
      push: h.push.mock.calls.map(([o]) => ({ ...o, copy: [o.copy('he'), o.copy('en')] })),
    });
    expect(await decide('approve')).toEqual({ status: 200, body: { ok: true, status: 'approved', moved: true } });
    const approved = seen();
    expect(asked()).toMatchObject({ status: 'approved', decided_by: 'coach' });

    Object.assign(member(), { group_id: 'g3', pending_group_id: 'g1', pending_group_from: '2099-01-03' });
    mem.tables.athlete_pack_history = [];
    for (const f of [h.push, h.deliver, h.chats, h.follows]) f.mockClear();
    expect((await PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify({ id: 'm', groupId: 'g2' }) }))).status).toBe(200);
    await flush();
    expect(approved).toEqual(seen());

    expect(approved.member).toMatchObject({ group_id: 'g2', pending_group_id: null, pending_group_from: null });
    expect(approved.history).toEqual([['g3', '2000-01-01', 'seed'], ['g2', today, 'coach']]);
    expect(approved.chats).toEqual([['g3', 'g2']]);
    expect(approved.follows).toEqual(['m']);
    expect(approved.days).toEqual([[week, [dow], false]]);
    expect(approved.push).toHaveLength(1);
    expect(approved.push[0]).toMatchObject({ athleteId: 'm', kind: 'pack_moved', actorAthleteId: 'coach' });
  });

  it('the watch refused the new days (another send is running): the push does not say the watch was updated', async () => {
    const body = () => h.push.mock.calls[0][0].copy('en').body as string;
    h.deliver.mockResolvedValueOnce({ status: 'failed', busy: true });
    await decide('approve');
    const { packMovedCopy } = await import('@/lib/notifications/copy');
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(body()).toBe(packMovedCopy('en', { lane: 2, resent: false, notUpdated: [dow] }).body);
    expect(body()).toMatch(/^Not updated on your watch: /);
  });

  it('a move that fails leaves the request open, and approving again works', async () => {
    onUpdate('athletes', () => ({ message: 'down' }));
    expect(await decide('approve')).toEqual({ status: 500, body: { error: 'failed' } });
    expect(asked()).toMatchObject({ status: 'pending', decided_at: null, decided_by: null });
    nothingMoved();
    h.db = mem.client;
    expect((await decide('approve')).body).toEqual({ ok: true, status: 'approved', moved: true });
    expect(h.push).toHaveBeenCalledTimes(1);
  });

  it('moved, but the request could not be closed: approving again closes it and tells nobody twice', async () => {
    onUpdate('group_change_requests', () => ({ message: 'down' }));
    expect((await decide('approve')).status).toBe(500);
    expect(member().group_id).toBe('g2');
    expect(asked().status).toBe('pending');
    expect(h.push).toHaveBeenCalledTimes(1);
    h.db = mem.client;
    expect((await decide('approve')).body).toEqual({ ok: true, status: 'approved', moved: false });
    expect(asked().status).toBe('approved');
    expect(h.push).toHaveBeenCalledTimes(1);
    expect(history()).toHaveLength(2);
  });

  it('two staff at once: one move, one history row, one push', async () => {
    const both = await Promise.all([decide('approve'), decide('approve')]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(both.filter((r) => r.body.moved)).toHaveLength(1);
    expect(member().group_id).toBe('g2');
    expect(asked().status).toBe('approved');
    expect(history()).toHaveLength(2);
    expect(h.push).toHaveBeenCalledTimes(1);
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.follows).toHaveBeenCalledTimes(1);
  });

  it('already decided: says which way, and does nothing', async () => {
    for (const status of ['approved', 'declined']) {
      asked().status = status;
      for (const d of ['approve', 'decline']) expect(await decide(d)).toEqual({ status: 200, body: { ok: true, alreadyHandled: true, decision: status } });
    }
    mem.tables.group_change_requests = [];
    expect((await decide('approve')).body).toEqual({ ok: true, alreadyHandled: true, decision: null });
    nothingMoved();
  });

  it('already in that pack: closed with no message, and the Saturday change is cancelled', async () => {
    member().group_id = 'g2';
    expect((await decide('approve')).body).toEqual({ ok: true, status: 'approved', moved: false });
    expect(member()).toMatchObject({ group_id: 'g2', pending_group_id: null, pending_group_from: null });
    expect(asked().status).toBe('approved');
    expect(h.push).not.toHaveBeenCalled();
    expect(history()).toEqual([]);
  });

  it('moved by hand since they asked: moves from the pack they are in now', async () => {
    member().group_id = 'g1';
    expect((await decide('approve')).body).toMatchObject({ status: 'approved', moved: true });
    expect(history()).toEqual([['g1', '2000-01-01', 'seed'], ['g2', today, 'coach']]);
    expect(h.chats.mock.calls[0][1]).toEqual(['g1', 'g2']);
  });

  it('moved by hand in the middle of the approve: that move stands, the request stays open', async () => {
    onUpdate('athletes', () => { member().group_id = 'g1'; });
    expect(await decide('approve')).toEqual({ status: 409, body: { error: 'moved-meanwhile', code: 'conflict' } });
    expect(member().group_id).toBe('g1');
    expect(asked().status).toBe('pending');
    expect(h.push).not.toHaveBeenCalled();
  });

  it('a member with no pack yet', async () => {
    member().group_id = null;
    expect((await decide('approve')).body).toMatchObject({ moved: true });
    expect(history()).toEqual([['g2', today, 'coach']]);
  });

  it('asked again for another pack in the middle: the new question stays open', async () => {
    onUpdate('athletes', () => { asked().to_group_id = 'g1'; });
    expect((await decide('approve')).body).toMatchObject({ status: 'approved', moved: true });
    expect(asked()).toMatchObject({ status: 'pending', to_group_id: 'g1' });
  });

  it('declined in the middle: the member has moved, so the record says approved', async () => {
    onUpdate('athletes', () => { asked().status = 'declined'; });
    expect((await decide('approve')).body).toMatchObject({ moved: true });
    expect(asked().status).toBe('approved');
  });

  it('pack deleted: refused, still open, and can be declined', async () => {
    mem.tables.groups = mem.tables.groups.filter((g) => g.id !== 'g2');
    expect(await decide('approve')).toEqual({ status: 409, body: { error: 'pack-gone', code: 'conflict' } });
    expect(asked().status).toBe('pending');
    nothingMoved();
    expect((await decide('decline')).body).toEqual({ ok: true, status: 'declined' });
  });

  it.each([['removed', { status: 'removed' }], ['revoked', { status: 'inactive' }], ['of another club', { coach_id: 'else' }]])('member %s: refused, nothing sent', async (_n, patch) => {
    Object.assign(member(), patch);
    expect(await decide('approve')).toEqual({ status: 409, body: { error: 'member-gone', code: 'conflict' } });
    expect(asked().status).toBe('pending');
    nothingMoved();
  });

  it('member not approved: moved and told, but nothing goes to the watch and the push does not say so', async () => {
    Object.assign(member(), { status: 'invited', approved: false });
    expect((await decide('approve')).body).toMatchObject({ moved: true });
    expect(h.deliver).not.toHaveBeenCalled();
    const quiet = h.push.mock.calls[0][0].copy('en');

    Object.assign(member(), { status: 'active', approved: true, group_id: 'g3' });
    asked().status = 'pending';
    await decide('approve');
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.push.mock.calls[1][0].copy('en')).not.toEqual(quiet);
  });

  it('staff approving their own request are not messaged, as in a move of their own', async () => {
    h.caller = { athleteId: 'm', isStaff: true, role: 'coach' };
    expect((await decide('approve')).body).toMatchObject({ moved: true });
    expect(h.push).not.toHaveBeenCalled();
  });
});

describe('the rest of the route', () => {
  it('decline is silent and changes nothing about the member', async () => {
    expect(await decide('decline')).toEqual({ status: 200, body: { ok: true, status: 'declined' } });
    expect(asked()).toMatchObject({ status: 'declined', decided_by: 'coach' });
    nothingMoved();
  });

  it('approving takes the right to move somebody by hand; the other staff still read and decline (A-06)', async () => {
    h.caller = { athleteId: 'ac', isStaff: true, role: 'academy_coach' };
    expect(await decide('approve')).toMatchObject({ status: 403, body: { code: 'staff_required' } });
    nothingMoved();
    expect(asked().status).toBe('pending');
    expect((await (await GET(new Request('http://x'))).json()).requests).toHaveLength(1);
    expect((await decide('decline')).body).toMatchObject({ status: 'declined' });
  });

  it('an academy manager approves for somebody in the academy only, as by hand (A-06)', async () => {
    h.caller = { athleteId: 'am', isStaff: true, role: 'academy_manager' };
    expect(await decide('approve')).toMatchObject({ status: 403, body: { code: 'not_in_academy' } });
    nothingMoved();
    member().is_academy = true;
    expect((await decide('approve')).body).toMatchObject({ status: 'approved', moved: true });
    expect(member().group_id).toBe('g2');
  });

  it('only staff', async () => {
    h.denied = new Response('{}', { status: 403 });
    expect((await decide('approve')).status).toBe(403);
    expect(asked().status).toBe('pending');
    nothingMoved();
  });

  it('GET says that an approve notifies, before migration 189 too', async () => {
    const get = async () => (await GET(new Request('http://x'))).json();
    expect(await get()).toMatchObject({ approveNotifies: true, requests: [{ id: 'r', athleteId: 'm', name: 'M', fromGroupId: 'g3', toGroupId: 'g2' }] });
    h.db = createMemoryDb({ schema: {} }).client;
    expect(await get()).toEqual({ requests: [], notReady: true, approveNotifies: true });
  });
});

describe('a "no" reaches the runner (A-04), behind pack_request_declined_push', () => {
  const on = () => mem.tables.feature_enablements.push({ feature: 'pack_request_declined_push', scope_type: 'club', scope_id: '*', enabled: true });
  const told = () => h.push.mock.calls.map(([p]) => p);

  it('off by default: nobody is told', async () => {
    expect((await decide('decline')).body).toEqual({ ok: true, status: 'declined' });
    expect(told()).toEqual([]);
  });

  it('on: once, also when two on the staff say no, and with no reason in it', async () => {
    on();
    await Promise.all([decide('decline'), decide('decline')]);
    await decide('decline');
    expect(told()).toHaveLength(1);
    expect(told()[0]).toMatchObject({ athleteId: 'm', kind: 'pack_moved', actorAthleteId: 'coach', url: '/dashboard/profile?tab=group' });
    expect(told()[0].copy('he').title).toContain('הבקשה לעבור דבוקה לא אושרה');
    expect(told()[0].copy('en').title).toContain('not approved');
    nothingMovedButTold();
  });
  const nothingMovedButTold = () => { expect(member()).toMatchObject({ group_id: 'g3' }); expect(h.deliver).not.toHaveBeenCalled(); };

  it.each([['under 21', { is_youth: true }], ['under 21 by the role', { extra_roles: ['u21'] }], ['waiting for approval', { approved: false }], ['removed', { status: 'removed' }]])('%s: declined, and nobody is told', async (_n, o) => {
    on();
    Object.assign(member(), o);
    expect((await decide('decline')).body).toEqual({ ok: true, status: 'declined' });
    expect(told()).toEqual([]);
  });

  it('the message could not go: the answer stands', async () => {
    on();
    h.push.mockRejectedValueOnce(new Error('down'));
    expect(await decide('decline')).toEqual({ status: 200, body: { ok: true, status: 'declined' } });
    expect(asked()).toMatchObject({ status: 'declined' });
  });
});
