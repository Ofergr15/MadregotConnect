// The rooms of the pack chat: the server owns them, and once an hour they hold the people of the pack. The describe that begins with
// "off" asks only what was so before, so it passes on the code from before too. In-memory DB and Stream, nothing leaves the test.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

let db: ReturnType<typeof createMemoryDb>;
let caller: Record<string, unknown>;
let broken: (q: { table: string; filters: string[] }) => boolean = () => false;
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
const pushed: string[] = [];
vi.mock('@/lib/push', () => ({ notifyAthlete: async (p: { athleteId: string }) => { pushed.push(p.athleteId); return {}; }, computeMutedAthleteIds: () => new Set() }));

type Made = { created_by_id?: string };
const rooms = new Map<string, Set<string>>();
const owner = new Map<string, string | undefined>();
const users: string[] = [];
let calls: string[] = [];
let ownerFails = false, stuck = false;
const channel = (_t: string, id: string, made?: Made) => ({
  create: async () => { calls.push(`create ${id}`); if (!rooms.has(id)) { rooms.set(id, new Set()); owner.set(id, made?.created_by_id); } },
  addMembers: async (ids: string[]) => { calls.push(`add ${id}`); ids.forEach((m) => rooms.get(id)?.add(m)); },
  removeMembers: async (ids: string[]) => { if (stuck) throw new Error('stream 503'); calls.push(`remove ${id}`); ids.forEach((m) => rooms.get(id)?.delete(m)); },
  queryMembers: async (_f: unknown, _s: unknown, o: { limit: number; offset: number }) => ({ members: [...(rooms.get(id) ?? [])].slice(o.offset, o.offset + o.limit).map((user_id) => ({ user_id })) }),
  sendMessage: async (m: { id?: string }) => { calls.push(`send ${id}`); if (!rooms.has(id)) throw new Error("Can't find channel"); return { message: { id: m.id ?? 'new' } }; },
});
let asked = 0;
let stream: object;
const newStream = () => ({
  channel,
  upsertUser: async (u: { id: string }) => { if (ownerFails) throw new Error('stream 503'); users.push(u.id); return {}; },
  upsertUsers: async (us: Array<{ id: string }>) => { users.push(...us.map((u) => u.id)); return {}; },
  queryChannels: async (f: { id: { $in: string[] } }) => { asked += 1; return f.id.$in.filter((id) => rooms.has(id)).map((id) => ({ id, data: { created_by: { id: owner.get(id) } }, state: { read: {}, messages: [] }, countUnread: () => 0 })); },
});
vi.mock('@/lib/stream/server', async (orig) => ({ ...(await orig<object>()), getStreamServerClient: () => { asked += 1; return stream; } }));

vi.mock('@/lib/group-chat/photos-server', async (orig) => ({ ...(await orig<object>()), renderChatPhoto: async () => ({}), storeChatPhoto: async () => ({ type: 'image', width: 1, height: 1, paths: {} }) }));

const chat = await import('@/app/api/group-chat/route');
const send = await import('@/app/api/group-chat/messages/route');
const photos = await import('@/app/api/group-chat/photos/route');
const old = await import('@/app/api/academy/threads/route');
const { syncGroupChats } = await import('@/lib/group-chat/server');
const { runPackChatSyncCli } = await import('@/lib/group-chat/sync-all');
const SERVER = 'madregot-club';
const keepRight = async () => (await import('@/lib/group-chat/keep-right')).keepPackChatsRight(db.client as never, new Date('2027-01-05T10:00:00Z'));

const SCHEMA = {
  groups: ['id', 'name'], pack_leaders: ['pack_id', 'athlete_id'], app_settings: ['key', 'value', 'updated_at'],
  athletes: ['id', 'name', 'email', 'avatar_url', 'last_seen_at', 'group_id', 'status', 'role', 'extra_roles', 'is_super_user', 'is_academy', 'is_youth', 'birth_date', 'approved', 'is_test_account'],
  group_chat_mutes: ['athlete_id', 'group_id', 'muted', 'muted_until', 'left_at', 'updated_at'], athlete_blocks: ['blocker_athlete_id', 'blocked_athlete_id'],
  feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
};
const P1 = 'academy-pack-p1', P2 = 'academy-pack-p2';
const person = (id: string, over: Record<string, unknown> = {}) => ({ id, name: id, email: `${id}@x`, group_id: 'p1', status: 'active', role: 'runner', extra_roles: [], is_super_user: false, is_academy: false, is_youth: false, birth_date: '1990-01-01', approved: true, is_test_account: false, ...over });
const on = (feature: string, scope_type = 'club', scope_id = '*') => db.tables.feature_enablements.push({ feature, scope_type, scope_id, enabled: true });
const room = (id: string, who: string[], by = 'ann') => { rooms.set(id, new Set(who)); owner.set(id, by); };
const inside = (id = P1) => [...(rooms.get(id) ?? [])].sort();
const req = (body: object) => new Request('http://x/y', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const open = () => chat.POST(req({ groupId: 'p1' }));
const say = () => send.POST(req({ groupId: 'p1', text: 'hi' }));
const photo = () => {
  const body = new FormData();
  body.set('groupId', 'p1');
  body.set('file', new Blob(['x'], { type: 'image/jpeg' }), 'x.jpg');
  return photos.POST(new Request('http://x/y', { method: 'POST', body }));
};
const openOld = () => old.POST(req({ kind: 'pack', packId: 'p1' }));

beforeEach(() => {
  for (const m of ['warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  broken = () => false; ownerFails = false; stuck = false; asked = 0; calls = []; stream = newStream();
  rooms.clear(); owner.clear(); users.length = 0; pushed.length = 0;
  chat.__resetGroupChatSyncMemo();
  db = createMemoryDb({ schema: SCHEMA, fail: (q) => (broken(q) ? { code: '57014', message: 'timeout' } : null) });
  db.tables.groups.push({ id: 'p1', name: 'one' }, { id: 'p2', name: 'two' });
  db.tables.athletes.push(person('ann'), person('bob'), person('dan', { group_id: 'p2' }), person('coach', { role: 'coach', group_id: null }));
  caller = { athleteId: 'ann', email: 'ann@x', isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner'] };
});
afterEach(() => vi.restoreAllMocks());

describe('off: as before', () => {
  it('nothing opens, and Stream is not asked', async () => {
    expect([(await open()).status, (await say()).status, (await openOld()).status]).toEqual([404, 404, 404]);
    expect([asked, calls, users]).toEqual([0, [], []]);
  });
  it('a move of a pack: the same calls, the same owner, and no other user is written', async () => {
    db.tables.athletes.find((a) => a.id === 'bob')!.group_id = 'p2';
    room(P1, ['ann', 'bob', 'coach']);
    expect(await syncGroupChats(db.client as never, ['p1', 'p2'], { moved: 'bob' })).toBe(true);
    expect(calls).toEqual([`create ${P1}`, `add ${P1}`, `remove ${P1}`, `create ${P2}`, `add ${P2}`]);
    expect([inside(P1), inside(P2)]).toEqual([['ann', 'coach'], ['bob', 'coach', 'dan']]);
    expect(owner.get(P2)).toBe('bob');
    expect(users).not.toContain(SERVER);
  });
  it('a room that is there is left as it is until somebody moves', () => { room(P1, ['ann', 'gone']); expect(inside()).toEqual(['ann', 'gone']); });
});

describe('the server is the owner of a new room', () => {
  it.each([['opened', 'native_pack_chat', open], ['written in first', 'native_pack_chat', say], ['opened on the older screen', 'academy_pack_chat', openOld]] as const)('%s', async (_n, feature, act) => {
    on(feature);
    expect((await act()).status).toBe(200);
    expect(owner.get(P1)).toBe(SERVER);
    expect(inside()).toEqual(['ann', 'bob', 'coach']); // the owner is not in it
  });
  it('made by a move while the chat is in use', async () => {
    on('native_pack_chat');
    expect(await syncGroupChats(db.client as never, ['p2'], { moved: 'dan', createdBy: 'dan' })).toBe(true);
    expect(owner.get(P2)).toBe(SERVER);
  });
  it.each([['opened', open], ['written in first', say], ['opened on the older screen', openOld], ['a photo is the first thing in it', photo]] as const)('not written at Stream, %s: the room is made, and its first member is the owner', async (_n, act) => {
    on('native_pack_chat'); on('academy_pack_chat');
    ownerFails = true;
    expect((await act()).status).toBe(200);
    expect([owner.get(P1), inside()]).toEqual(['ann', ['ann', 'bob', 'coach']]);
    expect(vi.mocked(console.warn).mock.calls.filter(([m]) => String(m).includes('owner of the rooms'))).toEqual([['group chat: the owner of the rooms was not written', expect.stringMatching(/^\S{1,40}$/)]]);
  });
  it.each([['opened', open], ['a photo is sent', photo]] as const)('not written at Stream, and the room is there already, %s: as always', async (_n, act) => {
    on('native_pack_chat');
    room(P1, ['ann', 'gone'], 'bob');
    ownerFails = true;
    expect((await act()).status).toBe(200);
    expect([owner.get(P1), inside()]).toEqual(['bob', ['ann', 'bob', 'coach']]);
    if (act === photo) expect(calls).toContain(`send ${P1}`);
  });
  it('written once and not at every open; one that failed is not kept as done, the next check of a room tries again', async () => {
    on('native_pack_chat');
    ownerFails = true;
    expect((await open()).status).toBe(200);
    expect(users).not.toContain(SERVER);
    ownerFails = false;
    rooms.clear(); chat.__resetGroupChatSyncMemo();
    expect((await open()).status).toBe(200);
    expect(owner.get(P1)).toBe(SERVER);
    chat.__resetGroupChatSyncMemo();
    expect((await open()).status).toBe(200);
    expect(users.filter((u) => u === SERVER)).toHaveLength(1);
  });
  it('the dry run counts rooms with another owner, and names nobody', async () => {
    room(P1, ['ann', 'bob', 'coach']); room(P2, ['dan', 'coach'], SERVER);
    const lines: string[] = [];
    expect(await runPackChatSyncCli({ db: db.client as never, stream: stream as never, argv: [], log: (l) => lines.push(l), ask: async () => '' })).toBe(0);
    expect(lines).toContain('chats whose owner at Stream is a member and not the server: 1');
    expect(lines.join('\n')).not.toMatch(/ann|bob|dan|p1/);
  });
});

describe('once an hour the rooms hold the people of the pack', () => {
  beforeEach(() => { on('pack_chat_hourly_right'); });
  it('nobody has the chat: the two switches are read, Stream is not asked, nobody is moved', async () => {
    room(P1, ['ann', 'gone']);
    on('academy_pack_chat');
    expect(await keepRight()).toBe(0);
    expect(db.log.map((q) => q.table)).toEqual(['feature_enablements', 'feature_enablements']);
    expect([asked, calls]).toEqual([0, []]);
  });
  it('a former leader goes out, a new leader and a new coach come in, nobody is told', async () => {
    on('native_pack_chat');
    room(P1, ['ann', 'bob', 'coach', 'wasleader']);
    db.tables.athletes.push(person('wasleader', { group_id: 'p2' }), person('leader', { group_id: 'p2' }), person('newcoach', { role: 'coach', group_id: null }));
    db.tables.pack_leaders.push({ pack_id: 'p1', athlete_id: 'leader' });
    expect(await keepRight()).toBe(1);
    expect(inside()).toEqual(['ann', 'bob', 'coach', 'leader', 'newcoach']);
    expect(pushed).toEqual([]);
    expect(calls.some((c) => c.startsWith('send'))).toBe(false);
    calls = [];
    expect(await keepRight()).toBe(0); // right already: read only
    expect(calls).toEqual([]);
  });
  it('a room nobody opened is not made', async () => { on('native_pack_chat'); expect(await keepRight()).toBe(0); expect(rooms.size).toBe(0); });
  it('one pack has it: the room of the other is not touched, though its coach has it too', async () => {
    on('native_pack_chat', 'athlete', 'ann'); on('native_pack_chat', 'athlete', 'coach');
    room(P1, ['ann', 'gone']); room(P2, ['dan', 'gone']);
    expect(await keepRight()).toBe(1);
    expect([inside(P1), inside(P2)]).toEqual([['ann', 'coach'], ['dan', 'gone']]);
  });
  it('who left the chat stays out; who is of the pack without the switch stays in', async () => {
    on('native_pack_chat', 'athlete', 'ann');
    db.tables.group_chat_mutes.push({ athlete_id: 'coach', group_id: 'p1', muted: false, muted_until: null, left_at: '2027-01-01' });
    room(P1, ['ann', 'bob', 'coach']);
    expect(await keepRight()).toBe(1);
    expect(inside()).toEqual(['ann', 'bob']);
  });
  it.each([
    ['the leaders', (q: { table: string }) => q.table === 'pack_leaders'], ['the birth dates', (q: { table: string; filters: string[] }) => q.table === 'athletes' && !q.filters.length],
    ['who left', (q: { table: string }) => q.table === 'group_chat_mutes'],
  ])('%s not read: the room is left as it is', async (_n, fails) => {
    on('native_pack_chat');
    room(P1, ['ann', 'gone']);
    broken = fails;
    expect(await keepRight()).toBe(0);
    expect([inside(), calls]).toEqual([['ann', 'gone'], []]);
  });
  it('not able to take them out: not counted, and the next hour tries again', async () => {
    on('native_pack_chat');
    room(P1, ['ann', 'bob', 'coach', 'gone']);
    stuck = true;
    expect(await keepRight()).toBe(0);
    stuck = false;
    expect(await keepRight()).toBe(1);
    expect(inside()).toEqual(['ann', 'bob', 'coach']);
  });
  it('the chat\'s own switch not read: an error in the cron\'s own list, and nothing is done', async () => {
    room(P1, ['gone']);
    broken = (q) => q.table === 'feature_enablements' && !q.filters.some((f) => f.includes('pack_chat_hourly_right'));
    await expect(keepRight()).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});

describe('the hourly step has its own switch', () => {
  const nothing = async () => {
    room(P1, ['ann', 'gone']);
    on('native_pack_chat');
    db.log.length = 0;
    expect(await keepRight()).toBe(0);
    expect(db.log.map((q) => q.table)).toEqual(['feature_enablements']);
    expect([asked, calls, users, inside()]).toEqual([0, [], [], ['ann', 'gone']]);
  };
  it('off: one read of it, no pack is read and Stream is not asked', nothing);
  it('not read: the same', async () => { on('pack_chat_hourly_right'); broken = (q) => q.table === 'feature_enablements'; await nothing(); });
  it.each([['athlete', 'ann'], ['squad', 'p1'], ['role', 'runner'], ['academy', 'academy']])('a row for less than the club (%s) does not start it', async (type, id) => { on('pack_chat_hourly_right', type, id); await nothing(); });
  it('on for the club: the tick runs it, in the first minutes of an hour', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-05T10:02:00Z') });
    try {
      delete process.env.CRON_SECRET;
      vi.spyOn(console, 'log').mockImplementation(() => {});
      const { GET } = await import('@/app/api/cron/tick/route');
      on('native_pack_chat');
      room(P1, ['ann', 'gone']);
      await GET(new Request('http://localhost/api/cron/tick'));
      expect(inside()).toEqual(['ann', 'gone']);
      on('pack_chat_hourly_right');
      await GET(new Request('http://localhost/api/cron/tick'));
      expect(inside()).toEqual(['ann', 'bob', 'coach']);
    } finally { vi.useRealTimers(); }
  }, 60_000);
});
