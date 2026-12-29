// A pack move that finds the member moved meanwhile: 409 `moved-meanwhile`, and nothing of it happens. The two routes that answer it from the
// shared move, POST /api/athletes/update-group and POST /api/admin/group-change-requests, with the real after-move code on an in-memory club.
// Only the push, the watch delivery, the chats and the follows are stubbed, and counted. The other routes: packManageRight.test.ts.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { israelToday, planWeekStartOf } from '@/lib/utils';

type Row = Record<string, any>;
const h = vi.hoisted(() => ({
  user: {} as Record<string, any>, after: [] as Array<() => unknown>,
  onQuery: null as null | ((q: Record<string, any>) => void), onMove: null as null | (() => void),
  push: vi.fn(async (_o: any) => ({})), deliver: vi.fn(async (..._a: any[]): Promise<any> => ({ status: 'success' })),
  chats: vi.fn(async (..._a: any[]) => {}), follows: vi.fn(async (..._a: any[]) => {}),
}));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: h.user }) }));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<object>()), readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (fn: () => unknown) => { h.after.push(fn); } }));
vi.mock('@/lib/push', () => ({ notifyAthlete: h.push }));
vi.mock('@/lib/watch', () => ({ appleCandidates: async () => new Set(), resolveWatchProvider: () => 'garmin', deliverWeek: h.deliver }));
vi.mock('@/lib/group-chat/server', () => ({ syncGroupChats: h.chats }));
vi.mock('@/lib/follows/club-sync', () => ({ syncClubFollows: h.follows }));

import { POST as updateGroup } from '@/app/api/athletes/update-group/route';
import { POST as decide } from '@/app/api/admin/group-change-requests/route';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [G1, G2, G3] = [901, 902, 903].map(id);
const [MEMBER, ME] = [1, 50].map(id);
const today = israelToday();
const week = planWeekStartOf(today);
const dow = Math.round((Date.parse(today) - Date.parse(week)) / 86_400_000);
const plan = (minutes: number) => ({ workouts: [{ dayOfWeek: dow, name: 'x', steps: [{ type: 'interval', durationType: 'time', durationValue: minutes }] }] });
const who = (...roles: string[]) => ({ athleteId: ME, email: 'me@example.test', role: roles[0], roles, isStaff: true, isSuperUser: false, canApprove: false });

const member = () => db.tables.athletes.find((r) => r.id === MEMBER)!;
const asked = () => db.tables.group_change_requests[0];
const tables = () => JSON.parse(JSON.stringify(db.tables)) as Record<string, Row[]>;

beforeEach(() => {
  Object.assign(h, { user: who('runner', 'academy_manager'), onQuery: null, onMove: null });
  h.after.length = 0;
  for (const f of [h.push, h.deliver, h.chats, h.follows]) f.mockClear();
  db = createMemoryDb({
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
      athletes: ['id', 'coach_id', 'name', 'email', 'group_id', 'status', 'approved', 'is_academy', 'pending_group_id', 'pending_group_from', 'role', 'extra_roles', 'is_super_user',
        'is_youth', 'birth_date', 'onboarding_status', 'created_at', 'garmin_auth', 'week_start_day'],
      group_change_requests: ['id', 'athlete_id', 'from_group_id', 'to_group_id', 'note', 'status', 'created_at', 'decided_at', 'decided_by'],
      athlete_pack_history: ['id', 'athlete_id', 'group_id', 'from_date', 'changed_by', 'created_at'],
      athlete_group_moves: ['id', 'athlete_id', 'from_group_id', 'to_group_id', 'from_date', 'moved_by_athlete_id', 'moved_by_email', 'reason', 'cancelled_pending_group_id', 'created_at'],
      weekly_plans: ['id', 'coach_id', 'week_start_date', 'athlete_id', 'status', 'parsed_workouts'],
      workout_deliveries: ['id', 'athlete_id', 'workout_date', 'status', 'workout_key'],
      coaches: ['id', 'email'],
    },
    fail: (q) => { h.onQuery?.(q); return null; },
  });
  [G1, G2, G3].forEach((gid, i) => db.tables.groups.push({ id: gid, coach_id: COACH_ID, name: `Group ${i + 1}`, created_at: `2026-01-0${i + 1}`, pace_profile: { marathonGoal: 9000 + i * 300 } }));
  const person = (pid: string, o: Row) => db.tables.athletes.push({
    id: pid, coach_id: COACH_ID, name: 'p', status: 'active', approved: true, is_academy: false, group_id: G1, pending_group_id: null, pending_group_from: null,
    role: 'runner', extra_roles: [], is_super_user: false, is_youth: false, birth_date: '1980-01-01', created_at: '2026-01-01', garmin_auth: 'x', ...o,
  });
  // Someone with a workout of today on the watch and a change that waits for Saturday: a move has all of its effects to make.
  person(MEMBER, { email: '1@example.test', pending_group_id: G3, pending_group_from: '2099-01-03' });
  person(ME, { email: 'me@example.test', group_id: G2 });
  db.tables.group_change_requests.push({ id: 'r', athlete_id: MEMBER, from_group_id: G1, to_group_id: G2, note: null, status: 'pending', created_at: '2026-12-20', decided_at: null, decided_by: null });
  db.tables.weekly_plans.push({ id: 'p', coach_id: COACH_ID, week_start_date: week, athlete_id: null, status: 'pushed', parsed_workouts: { group1: plan(10), group2: plan(20), group3: plan(30) } });
  db.tables.workout_deliveries.push({ id: 'd', athlete_id: MEMBER, workout_date: today, status: 'success' });
  // What the function of migration 326 does: the pack, the history, the record.
  db.client.rpc = async (_f: string, a: Row) => {
    const now = h.onMove; h.onMove = null; now?.();
    const p = member(); const from = p.group_id; const waited = p.pending_group_id;
    if (from === a.p_to_group_id) return { data: { status: 'unchanged', from_group_id: from }, error: null };
    const history = db.tables.athlete_pack_history;
    if (!history.length) history.push({ id: uid(), athlete_id: p.id, group_id: from, from_date: '2000-01-01', changed_by: 'seed' });
    history.push({ id: uid(), athlete_id: p.id, group_id: a.p_to_group_id, from_date: a.p_from_date, changed_by: 'coach' });
    db.tables.athlete_group_moves.push({ id: uid(), athlete_id: p.id, from_group_id: from, to_group_id: a.p_to_group_id, moved_by_athlete_id: a.p_by_athlete_id, reason: a.p_reason });
    Object.assign(p, { group_id: a.p_to_group_id, pending_group_id: null, pending_group_from: null });
    return { data: { status: 'moved', cancelled_pending_group_id: waited, from_group_id: from, to_group_id: a.p_to_group_id, move_id: 'mv' }, error: null };
  };
});

const answer = async (res: Response) => {
  const out = { status: res.status, body: await res.json() as Row };
  const waiting = h.after.length;
  for (const fn of h.after.splice(0)) await fn();
  return { ...out, waiting };
};
const req = (body: Row) => new Request('http://x/api', { method: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify(body) }) as any;
const byUpdate = async () => answer(await updateGroup(req({ email: '1@example.test', groupId: G2 })));
const byRequest = async () => answer(await decide(req({ id: 'r', decision: 'approve' })));
const byClubCoach = async () => { h.user = who('coach'); return byRequest(); };

/** `waiting: 0` = nothing was even put off until after the answer. */
const REFUSED = { status: 409, body: { error: 'moved-meanwhile', code: 'conflict' }, waiting: 0 };
const nobodyKnows = () => {
  expect(h.push).not.toHaveBeenCalled();
  expect(h.deliver).not.toHaveBeenCalled();
  expect(h.chats).not.toHaveBeenCalled();
  expect(h.follows).not.toHaveBeenCalled();
};
/** Somebody else's move, a moment before this one: at the last read of an academy manager's move, and at the write of a club coach's. */
const justBefore = () => {
  h.onQuery = (q) => {
    const last = q.table === 'athletes' && (q.op === 'update' || q.columns === 'group_id, pending_group_id, pending_group_from');
    if (last) { h.onQuery = null; member().group_id = G3; }
  };
};

describe('moved meanwhile', () => {
  it.each([['update-group', byUpdate], ['a request, by an academy manager', byRequest], ['a request, by a club coach', byClubCoach]])(
    'just before the move: refused, nothing is written, nobody is told, the watch is not touched (%s)', async (_w, move) => {
      const before = tables();
      justBefore();
      expect(await move()).toEqual(REFUSED);
      before.athletes.find((r) => r.id === MEMBER)!.group_id = G3; // the other move, and nothing else
      expect(tables()).toEqual(before);
      nobodyKnows();
    });

  it.each([['update-group', byUpdate], ['a request', byRequest]])(
    'inside the move itself: put back where the other move left them, nobody is told, the watch is not touched (%s)', async (_w, move) => {
      const before = tables();
      h.onMove = () => { member().group_id = G3; };
      expect(await move()).toEqual(REFUSED);
      before.athletes.find((r) => r.id === MEMBER)!.group_id = G3;
      const { athlete_group_moves: moves, athlete_pack_history: history, ...rest } = tables();
      const { athlete_group_moves: _m, athlete_pack_history: _h, ...was } = before;
      expect(rest).toEqual(was); // the member with the Saturday change, the request still open, the deliveries
      // There and back are both on record, and the pack from today is the one they are in.
      expect(moves.map((m) => [m.from_group_id, m.to_group_id, m.reason])).toEqual([[G3, G2, null], [G2, G3, 'moved meanwhile, put back']]);
      expect(history.at(-1)).toMatchObject({ group_id: G3, from_date: today });
      nobodyKnows();
    });

  it('after a refusal the same tap works: from the pack they are in now', async () => {
    justBefore();
    expect((await byRequest()).status).toBe(409);
    expect(asked().status).toBe('pending');
    expect(await byRequest()).toMatchObject({ status: 200, body: { ok: true, status: 'approved', moved: true } });
    expect(h.chats.mock.calls.map((c) => c[1])).toEqual([[G3, G2]]);
    expect(h.push).toHaveBeenCalledTimes(1);
  });
});

describe('the ordinary move', () => {
  it.each([['update-group', byUpdate], ['a request, by an academy manager', byRequest], ['a request, by a club coach', byClubCoach]])(
    'moves, tells them once and updates the watch once (%s)', async (_w, move) => {
      expect(await move()).toMatchObject({ status: 200, waiting: 1 });
      expect(member()).toMatchObject({ group_id: G2, pending_group_id: null, pending_group_from: null });
      expect(db.tables.athlete_pack_history.map((r) => [r.group_id, r.from_date])).toEqual([[G1, '2000-01-01'], [G2, today]]);
      expect(asked().status).toBe(move === byUpdate ? 'pending' : 'approved');
      expect(h.push).toHaveBeenCalledTimes(1);
      expect(h.push.mock.calls[0][0]).toMatchObject({ athleteId: MEMBER, kind: 'pack_moved', actorAthleteId: ME });
      expect(h.deliver).toHaveBeenCalledTimes(1);
      expect(h.chats.mock.calls.map((c) => c[1])).toEqual([[G1, G2]]);
      expect(h.follows.mock.calls.map((c) => c[1])).toEqual([MEMBER]);
    });
});
