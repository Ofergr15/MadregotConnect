import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * A group whose roster was not read, or only in part: the member's own chat left the list, and opening it said it is
 * only for the pack's members. Their own rows decide it, by the roster's rules: nobody gets a chat a full roster would
 * not have given them, whatever Stream still has.
 */
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/group-chat/switch', () => ({ hasPackChat: async () => true, havePackChat: async (_db: unknown, ids: string[]) => new Set(ids), withPackChat: async (_db: unknown, roster: unknown) => roster })); // on for everybody; packChatDoors.test.ts holds the switch
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'me', isStaff: false, isSuperUser: false, email: 'x@y', role: 'runner' } }),
}));
vi.mock('@/lib/athletes/test-caller-scope', () => ({ callerVisibility: async () => ({ scope: null, hidden: new Set(), sees: () => true }) }));

type Roster = { ids: string[]; complete: boolean };
let rosters: Record<string, Roster | Error> = {};
vi.mock('@/lib/packs/thread-server', () => ({
  packThreadMembers: async (_db: unknown, id: string) => {
    const r = rosters[id];
    if (r instanceof Error) throw r;
    return r ?? null;
  },
}));

let streamDown = false;
let broken = '';
let me: Record<string, unknown> = {};
const queryChannels = vi.fn(async (f: { id: { $in: string[] } }) => {
  if (streamDown) throw new Error('stream 503');
  return f.id.$in.map((id) => ({ id, state: { read: { me: { unread_messages: 2 } }, messages: [] }, countUnread: () => 2 }));
});
vi.mock('@/lib/stream/server', () => ({
  CHANNEL_TYPE: 'messaging', upsertStreamUsersFromAthletes: async () => undefined, getStreamServerClient: () => ({ queryChannels }),
}));

const chat = await import('@/app/api/group-chat/route');
const unread = await import('@/app/api/group-chat/unread/route');
const leave = await import('@/app/api/group-chat/leave/route');
const list = async () => { const r = await chat.GET(new Request('http://x/api/group-chat')); return { status: r.status, body: await r.json() }; };
const open = (groupId: string) => chat.POST(new Request('http://x/api/group-chat', { method: 'POST', body: JSON.stringify({ groupId }) }));

const IN: Roster = { ids: ['me', 'x'], complete: true };
const OUT: Roster = { ids: ['x'], complete: true };
const PART: Roster = { ids: ['x'], complete: false };

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({ fail: (q) => (q.table === broken ? { code: '57014', message: 'timeout' } : null), schema: { groups: ['id', 'name'],
    athletes: ['id', 'group_id', 'status', 'role', 'extra_roles', 'is_super_user', 'birth_date'], pack_leaders: ['pack_id', 'athlete_id'],
    group_chat_mutes: ['athlete_id', 'group_id', 'muted', 'muted_until', 'left_at'] } });
  db.tables.groups.push({ id: 'aaa', name: 'A' }, { id: 'bbb', name: 'B' });
  rosters = { aaa: IN, bbb: OUT };
  broken = '';
  me = { id: 'me', group_id: 'bbb', status: 'active', role: 'runner', extra_roles: [], is_super_user: false, birth_date: '1990-01-01' };
  db.tables.athletes.push(me);
  streamDown = false;
  queryChannels.mockClear();
});

describe('GET /api/group-chat', () => {
  it('every roster read: one Stream query and no mark', async () => {
    const { body } = await list();
    expect(body.chats.map((r: { groupId: string }) => r.groupId)).toEqual(['aaa']);
    expect(body).not.toHaveProperty('degraded');
    expect(body.chats[0]).not.toHaveProperty('degraded');
    expect(queryChannels).toHaveBeenCalledTimes(1);
  });
  it.each([['not read', new Error('timeout')], ['read in part', PART]])('roster %s: my chat stays, marked', async (_n, roster) => {
    rosters = { aaa: IN, bbb: roster };
    const { status, body } = await list();
    expect(status).toBe(200);
    expect(body.degraded).toBe(true);
    expect(body.chats.find((r: { groupId: string }) => r.groupId === 'bbb')).toMatchObject({ name: 'B', unread: 2, degraded: true });
    expect(body.chats.find((r: { groupId: string }) => r.groupId === 'aaa')).not.toHaveProperty('degraded');
  });
  it.each([
    ['a leader of it', () => { db.tables.pack_leaders.push({ pack_id: 'bbb', athlete_id: 'me' }); }, true],
    ['a coach', () => { me.role = 'coach'; }, true],
    ['the manager seat', () => { me.extra_roles = ['academy_manager']; }, true],
    ['a coach who was removed', () => { me.role = 'coach'; me.status = 'removed'; }, false],
    ['a runner of another pack', () => {}, false],
  ])('%s', async (_n, make, listed) => {
    me.group_id = 'aaa';
    make();
    rosters = { aaa: IN, bbb: new Error('timeout') };
    const { body } = await list();
    expect(body.chats.some((r: { groupId: string }) => r.groupId === 'bbb')).toBe(listed);
    if (!listed) expect(JSON.stringify(body)).not.toContain('"B"');
  });
  it('removed from the pack: not listed, even while Stream still has them in the room', async () => {
    me.status = 'removed';
    rosters = { aaa: IN, bbb: new Error('timeout') };
    const { body } = await list();
    expect(body.chats.map((r: { groupId: string }) => r.groupId)).toEqual(['aaa']);
    expect(body.degraded).toBe(true);
  });
  it('a chat they left stays off the list', async () => {
    rosters = { aaa: IN, bbb: new Error('timeout') };
    db.tables.group_chat_mutes.push({ athlete_id: 'me', group_id: 'bbb', muted: false, muted_until: null, left_at: '2026-12-01T00:00:00Z' });
    const { body } = await list();
    expect(body.chats.map((r: { groupId: string }) => r.groupId)).toEqual(['aaa']);
  });
  it('neither the rosters nor their own row read: an error, not an empty list', async () => {
    rosters = { aaa: new Error('timeout'), bbb: new Error('timeout') };
    broken = 'athletes';
    expect((await list()).status).toBe(500);
    rosters.aaa = IN;
    expect(await list()).toMatchObject({ status: 200, body: { degraded: true, chats: [{ groupId: 'aaa' }] } });
    streamDown = true;
    expect((await list()).body).toMatchObject({ degraded: true, streamError: expect.any(String) });
  });
});

describe('the other readers', () => {
  it('open: 403 only for a roster that was read', async () => {
    expect((await open('bbb')).status).toBe(403);
    rosters.bbb = PART;
    expect((await open('bbb')).status).toBe(500);
  });
  it('leave: the same', async () => {
    const post = () => leave.POST(new Request('http://x/api/group-chat/leave', { method: 'POST', body: JSON.stringify({ groupId: 'bbb' }) }));
    expect((await post()).status).toBe(403);
    rosters.bbb = PART;
    expect((await post()).status).toBe(500);
  });
  it('unread: counts my chat, marked', async () => {
    rosters = { aaa: IN, bbb: new Error('timeout') };
    expect(await (await unread.GET(new Request('http://x/api/group-chat/unread'))).json()).toEqual({ byGroup: { aaa: 2, bbb: 2 }, total: 4, streamError: null, degraded: true });
  });
});
