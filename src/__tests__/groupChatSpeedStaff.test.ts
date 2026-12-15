import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { createSyncMemo, isStaffGuest, mayEnter, mayOpen, visibleGroupIds } from '@/lib/group-chat/logic';

/**
 * fix/group-chat-speed: (a) a send answers without the full membership sync and pushes after the
 * response; (b) staff may open every group their list shows (and only those), and are added to
 * the Stream channel; (c) a repeat open within ~5 min skips the membership sync.
 */

const ME = uid();
const OTHER = uid();
const COACH = uid();
const GROUP = uid();
const OTHER_GROUP = uid();

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r) }));

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

let scope: { groupIds: Set<string> } | null = null;
vi.mock('@/lib/athletes/test-caller-scope', () => ({
  callerVisibility: async () => ({ scope, hidden: new Set(), sees: () => true }),
}));

const rooms: Record<string, string[]> = {};
const ensureGroupChannel = vi.fn();
const sendMessage = vi.fn(async (m: { id?: string }) => ({ message: { id: m.id || 'm1' } }));
const addMembers = vi.fn(async (_ids: string[]) => ({}));
vi.mock('@/lib/group-chat/server', () => ({
  groupChannelId: (g: string) => `pack-${g}`,
  groupChatMembers: async (_db: unknown, g: string) => (rooms[g] ? { ids: rooms[g], complete: true } : null),
  ensureGroupChannel: async (_s: unknown, _db: unknown, g: string, roster: { ids: string[] }) => {
    ensureGroupChannel(g, roster.ids);
    return { channel: { sendMessage }, id: `pack-${g}`, cid: `messaging:pack-${g}` };
  },
}));
const upsertUsers = vi.fn(async () => undefined);
vi.mock('@/lib/stream/server', () => ({
  CHANNEL_TYPE: 'messaging',
  upsertStreamUsersFromAthletes: () => upsertUsers(),
  getStreamServerClient: () => ({ channel: () => ({ sendMessage, addMembers }), getMessage: async () => ({}) }),
}));
let pushGate: Promise<void> = Promise.resolve();
const notifyAthlete = vi.fn(async (_o: { athleteId: string }) => { await pushGate; return { subscriptions: 1, delivered: 1 }; });
vi.mock('@/lib/push', () => ({ notifyAthlete: (o: { athleteId: string }) => notifyAthlete(o) }));

// Inside a request, `after` defers the work; capture it so the test can prove the response did not wait.
const deferred: Array<() => Promise<void>> = [];
let inRequest = false;
vi.mock('next/server', async (orig) => {
  const real = await orig<typeof import('next/server')>();
  return {
    ...real,
    after: (fn: () => Promise<void>) => {
      if (!inRequest) throw new Error('after() outside a request scope');
      deferred.push(fn);
    },
  };
});

const open = await import('@/app/api/group-chat/route');
const messages = await import('@/app/api/group-chat/messages/route');

const as = (athleteId: string | null, staff = false, superUser = false) => {
  resolveVerifiedCaller.mockResolvedValue({
    denied: null, caller: { athleteId, isStaff: staff, isSuperUser: superUser, email: 'x@y', role: staff ? 'coach' : 'runner' },
  });
};
const json = (url: string, body: unknown) =>
  new Request(`http://x${url}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  db = createMemoryDb({ schema: { groups: ['id', 'name'], athletes: ['id', 'name', 'group_id'], pack_leaders: ['pack_id', 'athlete_id'] } });
  db.tables.groups.push({ id: GROUP, name: 'קבוצה 1' }, { id: OTHER_GROUP, name: 'קבוצה 2' });
  db.tables.athletes.push({ id: ME, name: 'Me', group_id: GROUP }, { id: OTHER, name: 'Other', group_id: GROUP }, { id: COACH, name: 'Coach', group_id: null });
  rooms[GROUP] = [ME, OTHER];
  rooms[OTHER_GROUP] = [uid()];
  scope = null; inRequest = false; deferred.length = 0; pushGate = Promise.resolve();
  ensureGroupChannel.mockClear(); sendMessage.mockClear(); addMembers.mockClear(); notifyAthlete.mockClear();
  open.__resetGroupChatSyncMemo();
});

describe('entry agrees with the list', () => {
  it('mayOpen: staff only when listed; runners only by roster', () => {
    const staff = { athleteId: COACH, isStaff: true, isSuperUser: false };
    const runner = { athleteId: ME, isStaff: false, isSuperUser: false };
    expect(mayEnter(staff, [ME])).toBe(false);
    expect(mayOpen(staff, [ME], true)).toBe(true);
    expect(mayOpen(staff, [ME], false)).toBe(false);
    expect(mayOpen(runner, [OTHER], true)).toBe(false);
    expect(mayOpen(runner, [ME], false)).toBe(true);
    expect(mayOpen(staff, null, true)).toBe(false);
    expect(isStaffGuest(staff, [ME])).toBe(true);
    expect(isStaffGuest(staff, [COACH])).toBe(false);
    expect(isStaffGuest(runner, [OTHER])).toBe(false);
    // Every group a staff list shows, staff may open: same set, nothing wider.
    expect(visibleGroupIds(staff, [GROUP, OTHER_GROUP], null, [])).toEqual([GROUP, OTHER_GROUP]);
  });

  it('staff not in the roster opens a listed group and is added as a channel member', async () => {
    as(COACH, true);
    const res = await open.POST(json('/api/group-chat', { groupId: GROUP }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.members).toContain(COACH);
    expect(addMembers).toHaveBeenCalledWith([COACH]);
  });

  it('staff scoped (test account) away from a group is still refused', async () => {
    as(COACH, true);
    scope = { groupIds: new Set([OTHER_GROUP]) };
    const res = await open.POST(json('/api/group-chat', { groupId: GROUP }));
    expect(res.status).toBe(403);
  });

  it('a runner outside the roster is still refused (no widening)', async () => {
    as(ME);
    const res = await open.POST(json('/api/group-chat', { groupId: OTHER_GROUP }));
    expect(res.status).toBe(403);
    expect(addMembers).not.toHaveBeenCalled();
  });

  it('listed staff may also send', async () => {
    as(COACH, true);
    const res = await messages.POST(json('/api/group-chat/messages', { groupId: GROUP, text: 'hi' }));
    expect(res.status).toBe(200);
  });
});

describe('fast send', () => {
  it('answers {ok,id} without the membership sync, and pushes after the response', async () => {
    as(ME);
    inRequest = true;
    let release!: () => void;
    pushGate = new Promise((r) => { release = r; });
    const res = await messages.POST(json('/api/group-chat/messages', { groupId: GROUP, text: 'hello', id: 'abcdefgh1' }));
    expect(await res.json()).toEqual({ ok: true, id: 'abcdefgh1' });
    expect(ensureGroupChannel).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(notifyAthlete).not.toHaveBeenCalled();
    expect(deferred).toHaveLength(1);
    release();
    await deferred[0]();
    expect(notifyAthlete.mock.calls.map(([o]) => o.athleteId)).toEqual([OTHER]);
  });

  it('a never-created channel is created once, then the message sends', async () => {
    as(ME);
    sendMessage.mockRejectedValueOnce(new Error('StreamChat error: channel messaging:pack-x does not exist'));
    const res = await messages.POST(json('/api/group-chat/messages', { groupId: GROUP, text: 'first' }));
    expect(res.status).toBe(200);
    expect(ensureGroupChannel).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  it('a non-member is refused before anything is sent', async () => {
    as(ME);
    const res = await messages.POST(json('/api/group-chat/messages', { groupId: OTHER_GROUP, text: 'x' }));
    expect(res.status).toBe(403);
    expect(sendMessage).not.toHaveBeenCalled();
  });
});

describe('repeat open', () => {
  it('skips the membership sync within the window, runs it again after', async () => {
    as(ME);
    await open.POST(json('/api/group-chat', { groupId: GROUP }));
    await open.POST(json('/api/group-chat', { groupId: GROUP }));
    expect(ensureGroupChannel).toHaveBeenCalledTimes(1);
  });

  it('createSyncMemo expires after the ttl', () => {
    let t = 0;
    const memo = createSyncMemo(1000, () => t);
    expect(memo.fresh('g')).toBe(false);
    memo.mark('g');
    t = 999; expect(memo.fresh('g')).toBe(true);
    t = 1000; expect(memo.fresh('g')).toBe(false);
  });
});
