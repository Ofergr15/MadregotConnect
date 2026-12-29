// Who is in a room of the pack chat, while `pack_chat_hourly_right` is off: only an open, a message, a pack move or a post changes it. This very
// file passes on the server from before the hourly step too (9aa809c88). In-memory DB and Stream, nothing leaves the test.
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
let before = 0; // the step just before the rooms' place in the tick
vi.mock('@/lib/group-chat/joined-line', () => ({ runJoinedLines: async () => { before += 1; return 0; } }));
vi.mock('@/lib/stream/server', async (orig) => ({ ...(await orig<object>()), getStreamServerClient: () => { asked += 1; return stream; } }));

const chat = await import('@/app/api/group-chat/route');
const send = await import('@/app/api/group-chat/messages/route');
const old = await import('@/app/api/academy/threads/route');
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
  broken = () => false; ownerFails = false; stuck = false; asked = 0; before = 0; calls = []; stream = newStream();
  rooms.clear(); owner.clear(); users.length = 0; pushed.length = 0;
  chat.__resetGroupChatSyncMemo();
  db = createMemoryDb({ schema: SCHEMA, fail: (q) => (broken(q) ? { code: '57014', message: 'timeout' } : null) });
  db.tables.groups.push({ id: 'p1', name: 'one' }, { id: 'p2', name: 'two' });
  db.tables.athletes.push(person('ann'), person('bob'), person('dan', { group_id: 'p2' }), person('coach', { role: 'coach', group_id: null }));
  caller = { athleteId: 'ann', email: 'ann@x', isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner'] };
});
afterEach(() => vi.restoreAllMocks());

describe('nobody opens anything', () => {
  it.each([['native_pack_chat', 'club', '*'], ['native_pack_chat', 'role', 'runner'], ['native_pack_chat', 'athlete', 'ann'], ['academy_pack_chat', 'club', '*']])('a whole day of the tick, %s for %s %s: every room is as it was, and Stream is not asked', async (feature, type, id) => {
    on(feature, type, id);
    db.tables.athletes.push(person('leader', { group_id: 'p2' }), person('left', { status: 'removed' }));
    db.tables.pack_leaders.push({ pack_id: 'p1', athlete_id: 'leader' });
    room(P1, ['ann', 'gone', 'left']); room(P2, ['bob']);
    delete process.env.CRON_SECRET;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { GET } = await import('@/app/api/cron/tick/route');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (let h = 0; h < 24; h += 1) { vi.setSystemTime(new Date(Date.UTC(2027, 0, 5, h, 2))); await GET(new Request('http://localhost/api/cron/tick')); }
    } finally { vi.useRealTimers(); }
    expect(before).toBe(24);
    expect([asked, calls, users]).toEqual([0, [], []]);
    expect([inside(P1), inside(P2)]).toEqual([['ann', 'gone', 'left'], ['bob']]);
  }, 60_000);
});

describe('what does change a room, changes it as it did', () => {
  it.each([['opened', 'native_pack_chat', open], ['opened on the older screen', 'academy_pack_chat', openOld]] as const)('%s: who belongs comes in, who does not goes out', async (_n, feature, act) => {
    on(feature);
    room(P1, ['ann', 'gone']); room(P2, ['bob']);
    expect((await act()).status).toBe(200);
    expect([inside(P1), inside(P2)]).toEqual([['ann', 'bob', 'coach'], ['bob']]);
  });
  it('a message in a room that is there changes nobody, and the first one makes the room', async () => {
    on('native_pack_chat');
    room(P1, ['ann', 'gone']);
    expect((await say()).status).toBe(200);
    expect(inside()).toEqual(['ann', 'gone']);
    rooms.clear();
    expect((await say()).status).toBe(200);
    expect(inside()).toEqual(['ann', 'bob', 'coach']);
  });
  it.each([['with the chat on', true, ['bob', 'coach', 'dan']], ['with it off', false, ['bob', 'coach', 'dan']]] as const)('a pack move, %s', async (_n, isOn, there) => {
    if (isOn) on('native_pack_chat');
    db.tables.athletes.find((a) => a.id === 'bob')!.group_id = 'p2';
    room(P1, ['ann', 'bob', 'coach']); room(P2, ['dan']);
    expect(await syncGroupChats(db.client as never, ['p1', 'p2'], { moved: 'bob' })).toBe(true);
    expect([inside(P1), inside(P2)]).toEqual([['ann', 'coach'], [...there]]);
  });
  it('one person has it: only they are put in, and who is of the pack stays', async () => {
    on('native_pack_chat', 'athlete', 'ann');
    room(P1, ['bob']);
    expect((await open()).status).toBe(200);
    expect(inside()).toEqual(['ann', 'bob']);
  });
});
