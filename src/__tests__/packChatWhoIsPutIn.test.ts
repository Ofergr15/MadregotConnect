// Who is put in a room of the pack chat: people of the club, and nobody is taken out for it. In-memory DB and Stream, nothing leaves the test.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

let db: ReturnType<typeof createMemoryDb>;
let caller: Record<string, unknown>;
let broken: (q: { table: string; columns?: string; filters: string[] }) => boolean = () => false;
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

const chat = await import('@/app/api/group-chat/route');
const send = await import('@/app/api/group-chat/messages/route');
const old = await import('@/app/api/academy/threads/route');
const { keepPackChatsRight } = await import('@/lib/group-chat/keep-right');
const { syncGroupChats } = await import('@/lib/group-chat/server');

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

const keepRight = () => keepPackChatsRight(db.client as never, new Date('2027-01-05T10:00:00Z'));
const move = () => syncGroupChats(db.client as never, ['p1'], { moved: 'bob' });
/** Whatever writes who is in the room of p1. */
const WAYS: Array<[string, () => Promise<unknown>]> = [
  ['the chat is opened', open], ['the older screen is opened', openOld], ['the first message', say], ['a pack move', move], ['a post of the pack', () => syncGroupChats(db.client as never, ['p1'])],
  ['the hourly step', async () => { on('pack_chat_hourly_right'); return keepRight(); }],
];
const SEATS: Array<[string, Record<string, unknown>]> = [
  ['the admin role', { role: 'admin' }], ['the manager seat', { extra_roles: ['academy_manager'] }], ['super user', { is_super_user: true }], ['a pack to lead', {}],
];
const seat = (over: Record<string, unknown>) => {
  db.tables.athletes.push(person('past', { status: 'removed', group_id: null, ...over }));
  if (!Object.keys(over).length) db.tables.pack_leaders.push({ pack_id: 'p1', athlete_id: 'past' });
};
/** The room is there, except for the first message, which makes it. */
const roomFor = (way: string, who: string[]) => { if (way !== 'the first message') room(P1, who); };

describe.each(WAYS)('%s', (way, act) => {
  beforeEach(() => { on('native_pack_chat'); on('academy_pack_chat'); });
  it.each(SEATS)('not in the club today, with %s: not put in, and everybody else is', async (_n, over) => {
    seat(over); roomFor(way, ['ann']);
    await act();
    expect(inside()).toEqual(['ann', 'bob', 'coach']);
    db.tables.athletes.find((a) => a.id === 'past')!.status = 'active';
    chat.__resetGroupChatSyncMemo(); rooms.delete(P1); roomFor(way, ['ann']);
    await act();
    expect(inside()).toEqual(['ann', 'bob', 'coach', 'past']);
  });
  it.each(SEATS)('in the room already, with %s: not taken out', async (_n, over) => {
    seat(over); room(P1, ['ann', 'past']);
    await act();
    expect(inside()).toContain('past');
  });
  it('active staff are put in, with a pack or without', async () => {
    db.tables.athletes.push(person('boss', { role: 'admin', group_id: null }), person('manager', { extra_roles: ['academy_manager'], group_id: 'p2' }), person('acoach', { role: 'academy_coach', group_id: null }));
    roomFor(way, ['ann']);
    await act();
    expect(inside()).toEqual(['acoach', 'ann', 'bob', 'boss', 'coach', 'manager']);
  });
  it('who is in the club was not read: nobody is put in, and nobody of the pack is taken out', async () => {
    seat({ role: 'admin' }); roomFor(way, ['ann', 'coach', 'past']);
    broken = (q) => q.table === 'athletes' && q.columns === 'id, email, status';
    await act();
    expect(inside()).toEqual(way === 'the first message' ? [] : ['ann', 'coach', 'past']);
    broken = () => false;
    await act(); // and the next time is a try again
    expect(inside()).toEqual(way === 'the first message' ? ['ann', 'bob', 'coach'] : ['ann', 'bob', 'coach', 'past']);
  });
});

it('the owner\'s own address is never taken as out of the club', async () => {
  const { SUPER_USER_EMAIL } = await import('@/lib/constants');
  on('native_pack_chat');
  db.tables.athletes.push(person('owner', { status: 'removed', role: 'admin', group_id: null, email: SUPER_USER_EMAIL }));
  await open();
  expect(inside()).toContain('owner');
});

it('the hourly step does not come back to a room for somebody it will not put in', async () => {
  on('native_pack_chat'); on('pack_chat_hourly_right');
  seat({ role: 'admin' }); room(P1, ['ann', 'bob', 'coach']);
  expect(await keepRight()).toBe(0);
  expect(calls).toEqual([]);
});

it('the look-only count does not count them as missing', async () => {
  const { runPackChatSyncCli } = await import('@/lib/group-chat/sync-all');
  on('native_pack_chat'); seat({ role: 'admin' }); room(P1, ['ann', 'bob', 'coach']);
  const lines: string[] = [];
  expect(await runPackChatSyncCli({ db: db.client as never, stream: stream as never, argv: [], log: (l) => lines.push(l), ask: async () => '' })).toBe(0);
  expect(lines.join('\n')).toMatch(/added at the next open, not by this script\): 0 /);
});
