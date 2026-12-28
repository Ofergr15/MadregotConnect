// The same pack request, and the same core-squad switch, sent again: told once. Invented people; nothing is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

let db: ReturnType<typeof createMemoryDb>;
const staff = vi.fn(async (_p: unknown) => {});
const push = vi.fn(async (_p: { kind: string }) => ({ delivered: 1 }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: staff }));
vi.mock('@/lib/push', () => ({ notifyAthlete: push }));
vi.mock('@/lib/athletes/test-accounts', async (o) => ({ ...(await o<object>()), testOnlyGroupIds: async () => new Set() }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await o<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'r1', role: 'runner', roles: ['runner'] } }) }));
vi.mock('@/lib/auth/require-admin', async (o) => ({ ...(await o<object>()), requireAdminCaller: async () => ({ denied: null }) }));
vi.mock('@/lib/core-runner-add', async (o) => ({ ...(await o<object>()), openCoreRound: async () => {
  const raw = db.tables.podium_rounds[0];
  return raw ? { round: { id: raw.id, title: 'Order', locksAt: null }, raw } : null;
} }));

const { POST } = await import('@/app/api/onboarding/group-change/route');
const { PUT } = await import('@/app/api/admin/core-runners/route');
const send = async (fn: (r: Request) => Promise<Response>, body: object) => {
  const r = await fn(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }));
  return { status: r.status, body: await r.json() };
};

beforeEach(() => {
  staff.mockClear(); push.mockClear();
  db = createMemoryDb({ schema: {
    athletes: ['id', 'name', 'gender', 'group_id', 'role', 'is_core_runner'], groups: ['id', 'name', 'coach_id'], club_perks: ['id', 'active', 'tier'],
    group_change_requests: ['id', 'athlete_id', 'from_group_id', 'to_group_id', 'note', 'status'], podium_rounds: ['id', 'notified_open_ids'],
  }, defaults: { group_change_requests: () => ({ status: 'pending' }) } });
  db.tables.athletes.push({ id: 'r1', name: 'Runner', gender: null, group_id: 'g1', role: 'runner', is_core_runner: false });
  for (const id of ['g1', 'g2', 'g3']) db.tables.groups.push({ id, name: id, coach_id: COACH_ID });
});

describe('a request to move pack', () => {
  it('asked twice: the same open request, staff told once', async () => {
    const first = await send(POST, { toGroupId: 'g2', note: 'closer' });
    expect(first).toMatchObject({ status: 200, body: { ok: true, request: { status: 'pending', toGroupId: 'g2' } } });
    expect(await send(POST, { toGroupId: 'g2', note: ' closer ' })).toEqual(first);
    expect(db.tables.group_change_requests).toHaveLength(1);
    expect(staff).toHaveBeenCalledTimes(1);
  });
  it('another pack, another note, or a new request after a decision: told', async () => {
    await send(POST, { toGroupId: 'g2' });
    await send(POST, { toGroupId: 'g3' });
    await send(POST, { toGroupId: 'g3', note: 'closer' });
    expect(db.tables.group_change_requests).toHaveLength(1);
    expect(staff).toHaveBeenCalledTimes(3);
    db.tables.group_change_requests[0].status = 'declined';
    await send(POST, { toGroupId: 'g3', note: 'closer' });
    expect(staff).toHaveBeenCalledTimes(4);
  });
});

describe('into the core squad', () => {
  const kinds = () => push.mock.calls.map(([p]) => p.kind);
  const on = (isCoreRunner = true, o = {}) => send(PUT, { athleteId: 'r1', isCoreRunner, ...o });
  it('switched on twice: one welcome; out and in again: welcomed again', async () => {
    expect([(await on()).status, (await on()).status]).toEqual([200, 200]);
    expect(kinds()).toEqual(['core_welcome']);
    await on(false); await on();
    expect(kinds()).toEqual(['core_welcome', 'core_welcome']);
  });
  it('the open order is told once, and to somebody already in who was not told', async () => {
    db.tables.podium_rounds.push({ id: 'p1', notified_open_ids: null });
    db.tables.athletes[0].is_core_runner = true;
    await on(true, { podium: true }); await on(true, { podium: true });
    expect(kinds()).toEqual(['podium_round']);
    expect(db.tables.podium_rounds[0].notified_open_ids).toEqual(['r1']);
  });
});
