import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * The doors of the pack chat, through the real routes over a memory database and a memory Stream: nobody under 21 in the
 * room, the older route through the same gate, the switch held by the server, and other people's words removed by an
 * admin only. A read that failed lets nobody in.
 */
let db: ReturnType<typeof createMemoryDb>;
let caller: Record<string, unknown>;
let broken: (q: { table: string; columns?: string; filters: string[] }) => boolean = () => false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => {
  const ok = async () => ({ denied: null, caller });
  return { ...(await orig<object>()), resolveVerifiedCaller: ok, requireStaffCaller: ok, requirePackLeader: ok };
});
const pushed: string[] = [];
vi.mock('@/lib/push', () => ({
  notifyAthlete: async (p: { athleteId: string }) => { pushed.push(p.athleteId); return {}; }, computeMutedAthleteIds: () => new Set(),
}));

/** Memory Stream: channel id → members; messages by id. */
const rooms = new Map<string, Set<string>>();
const messages = new Map<string, { id: string; cid: string; type: string; created_at: string; user: { id: string } }>();
let streamDown = false;
let stuck = false; // nobody can be taken out
const calls: string[] = [];
const added: string[][] = [];
const written: string[] = []; // whose name and photo went to Stream
const channel = (_t: string, id: string) => ({
  create: async () => { if (!rooms.has(id)) rooms.set(id, new Set()); },
  addMembers: async (ids: string[]) => { if (ids.length > 100) throw new Error('at most 100'); calls.push(`add ${id}`); added.push([...ids].sort()); ids.forEach((m) => rooms.get(id)?.add(m)); },
  removeMembers: async (ids: string[]) => { if (stuck) throw new Error('stream 503'); if (ids.length > 100) throw new Error('at most 100'); calls.push(`remove ${id}`); ids.forEach((m) => rooms.get(id)?.delete(m)); },
  queryMembers: async (_f: unknown, _s: unknown, o: { limit: number; offset: number }) => ({
    members: [...(rooms.get(id) ?? [])].slice(o.offset, o.offset + o.limit).map((user_id) => ({ user_id })),
  }),
  sendMessage: async (m: { id?: string }) => { calls.push(`send ${id}`); return { message: { id: m.id ?? 'new' } }; },
  markRead: async () => ({}),
});
const stream = {
  channel,
  upsertUser: async () => ({}),
  upsertUsers: async (users: Array<{ id: string }>) => { written.push(...users.map((u) => u.id)); return {}; },
  revokeUserToken: async () => ({}),
  queryChannels: async (f: { id?: { $in: string[] }; members?: { $in: string[] } }) => (f.id?.$in ?? [...rooms.keys()].filter((id) => rooms.get(id)!.has(f.members!.$in[0]))).filter((id) => rooms.has(id))
    .map((id) => ({ id, state: { read: {}, messages: [] }, countUnread: () => 1 })),
  getMessage: async (id: string) => {
    if (streamDown) throw new Error('stream 503');
    const message = messages.get(id);
    if (!message) throw new Error('message not found');
    return { message };
  },
  deleteMessage: async (id: string) => { calls.push(`delete ${id}`); return {}; },
};
vi.mock('@/lib/stream/server', async (orig) => ({ ...(await orig<object>()), getStreamServerClient: () => stream }));

const chat = await import('@/app/api/group-chat/route');
const unread = await import('@/app/api/group-chat/unread/route');
const send = await import('@/app/api/group-chat/messages/route');
const read = await import('@/app/api/group-chat/read/route');
const search = await import('@/app/api/group-chat/search/route');
const photos = await import('@/app/api/group-chat/photos/route');
const reactions = await import('@/app/api/group-chat/reactions/route');
const mute = await import('@/app/api/group-chat/mute/route');
const leave = await import('@/app/api/group-chat/leave/route');
const old = await import('@/app/api/academy/threads/route');
const moment = await import('@/app/api/packs/[id]/moments/[mid]/send/route');
const reports = await import('@/app/api/moderation/reports/route');
const { packThreadMembers } = await import('@/lib/packs/thread-server');
const { ownGroups, syncGroupChats } = await import('@/lib/group-chat/server');
const { endChatSession } = await import('@/lib/stream/end-chat');
const { runPackChatSyncCli } = await import('@/lib/group-chat/sync-all');

const ATHLETE = ['id', 'name', 'email', 'avatar_url', 'last_seen_at', 'group_id', 'status', 'role', 'extra_roles', 'is_super_user', 'is_academy', 'is_youth', 'birth_date', 'approved', 'is_test_account'];
const SCHEMA = {
  groups: ['id', 'name'], athletes: ATHLETE, pack_leaders: ['pack_id', 'athlete_id'],
  app_settings: ['key', 'value', 'updated_at'],
  group_chat_mutes: ['athlete_id', 'group_id', 'muted', 'muted_until', 'left_at', 'updated_at'], athlete_blocks: ['blocker_athlete_id', 'blocked_athlete_id'],
  feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
  group_chat_message_audit: ['group_id', 'message_id', 'action', 'actor_athlete_id', 'actor_as', 'author_athlete_id', 'old_text', 'new_text'],
  pack_moments: ['id', 'pack_id', 'kind', 'body', 'send_at', 'sent_at', 'sent_by', 'ready_by'],
  content_reports: ['id', 'reporter_athlete_id', 'target_type', 'target_id', 'author_athlete_id', 'reason', 'note', 'status', 'created_at', 'handled_at', 'handled_by'],
  moderation_actions: ['report_id', 'target_type', 'target_id', 'action', 'outcome', 'actor_athlete_id', 'note', 'reports_closed'],
};
const ROOM = 'academy-pack-p1';
const person = (id: string, over: Record<string, unknown> = {}) => ({
  id, name: id, email: `${id}@x`, group_id: 'p1', status: 'active', role: 'runner', extra_roles: [], is_super_user: false, is_academy: false, is_youth: false, birth_date: '1990-01-01', approved: true, is_test_account: false, ...over,
});
const on = (feature: string, scope_type = 'club', scope_id = '*', enabled = true) => db.tables.feature_enablements.push({ feature, scope_type, scope_id, enabled });
const as = (id: string, over: Record<string, unknown> = {}) => { caller = { athleteId: id, email: `${id}@x`, isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner'], ...over }; };
const COACH = { isStaff: true, role: 'coach', roles: ['coach'] }, ADMIN = { isStaff: true, role: 'admin', roles: ['admin'] };
const req = (method: string, body?: object, qs = '') => new Request(`http://x/y${qs}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
const roster = async () => (await packThreadMembers(db.client as never, 'p1'))!.ids.sort();
const move = (moved: string, packs: string[]) => syncGroupChats(db.client as never, packs, { moved });
const openOld = () => old.POST(req('POST', { kind: 'pack', packId: 'p1' }));
const openNew = () => chat.POST(req('POST', { groupId: 'p1' }));

function reset(schema: Record<string, string[]> = SCHEMA, maxRows?: number) {
  db = createMemoryDb({ schema, ...(maxRows ? { maxRows } : {}), fail: (q) => (broken(q) ? { code: '57014', message: 'timeout' } : null) });
  db.tables.groups.push({ id: 'p1', name: 'one' }, { id: 'p2', name: 'two' });
  db.tables.athletes.push(person('ann'), person('bob'), person('coach', { role: 'coach', group_id: null }), person('boss', { role: 'admin', group_id: null }));
}
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  broken = () => false; streamDown = false; stuck = false;
  rooms.clear(); messages.clear(); calls.length = 0; added.length = 0; written.length = 0; pushed.length = 0;
  chat.__resetGroupChatSyncMemo();
  reset();
  as('ann');
});

describe('step 3: nobody under 21 in the room', () => {
  it.each([
    ['is_youth', { is_youth: true }, false],
    ['role u21 without the mark', { role: 'u21' }, false],
    ['marked, and leads the pack', { is_youth: true, leads: true }, false],
    ['marked, and has the super user flag only', { is_youth: true, is_super_user: true }, false],
    ['marked, with a coach role', { is_youth: true, role: 'coach' }, true],
    ['role u21 with an extra coach role', { role: 'u21', extra_roles: ['coach'] }, true],
    ['an adult', {}, true],
  ])('%s', async (_n, { leads, ...row }: Record<string, unknown>, inRoom) => {
    db.tables.athletes.push(person('kid', row));
    if (leads) db.tables.pack_leaders.push({ pack_id: 'p1', athlete_id: 'kid' });
    expect((await roster()).includes('kid')).toBe(inRoom);
    expect((await ownGroups(db.client as never, 'kid', ['p1'])).ids).toEqual(inRoom ? ['p1'] : []);
  });
  it('migration 414 not pasted: the role alone decides, and the chat works', async () => {
    reset({ ...SCHEMA, athletes: ATHLETE.filter((c) => c !== 'is_youth') });
    db.tables.athletes.push({ ...person('kid', { role: 'u21' }), is_youth: undefined });
    expect(await roster()).toEqual(['ann', 'bob', 'boss', 'coach']);
  });
  it.each([['is_youth', 'is_youth=eq.true'], ['the role', 'role=eq.u21']])('%s not read: refused, nobody is added, nothing is listed as empty', async (_n, filter) => {
    on('native_pack_chat');
    rooms.set(ROOM, new Set());
    broken = (q) => q.table === 'athletes' && q.filters.includes(filter);
    await expect(roster()).rejects.toThrow('youth');
    expect(await ownGroups(db.client as never, 'ann', ['p1'])).toEqual({ ids: [], complete: false });
    expect((await openNew()).status).toBe(500);
    expect((await openOld()).status).toBe(500);
    expect((await chat.GET(req('GET'))).status).toBe(500);
    await syncGroupChats(db.client as never, ['p1']);
    expect(calls).toEqual([]);
  });
  it('the only runner of a group is under 21: they are refused, on both routes and on the list', async () => {
    on('native_pack_chat');
    db.tables.athletes.push(person('kid', { group_id: 'p2', is_youth: true }));
    as('kid');
    expect((await chat.POST(req('POST', { groupId: 'p2' }))).status).toBe(403);
    expect((await old.POST(req('POST', { kind: 'pack', packId: 'p2' }))).status).toBe(403);
    expect((await (await chat.GET(req('GET'))).json()).chats).toEqual([]);
    expect(calls).toEqual([]);
  });
  it('one already inside is taken out when somebody opens the chat', async () => {
    on('native_pack_chat');
    db.tables.athletes.push(person('kid', { is_youth: true }));
    rooms.set(ROOM, new Set(['ann', 'kid']));
    expect((await openNew()).status).toBe(200);
    expect([...rooms.get(ROOM)!].sort()).toEqual(['ann', 'bob', 'boss', 'coach']);
  });
  it('the list asks who is under 21 once, not once per pack', async () => {
    on('native_pack_chat');
    await chat.GET(req('GET'));
    expect(db.log.filter((q) => q.filters.includes('role=eq.u21'))).toHaveLength(1);
  });
  it('a leader who is under 21 cannot send a moment into the chat', async () => {
    on('native_pack_chat');
    db.tables.athletes.push(person('kid', { is_youth: true }));
    db.tables.pack_moments.push({ id: 'm1', pack_id: 'p1', kind: 'x', body: 'hi', send_at: null, sent_at: null, ready_by: null });
    as('kid');
    const res = await moment.POST(req('POST'), { params: Promise.resolve({ id: 'p1', mid: 'm1' }) });
    expect([res.status, (await res.json()).code]).toEqual([422, 'chat_off']);
    as('ann');
    expect((await moment.POST(req('POST'), { params: Promise.resolve({ id: 'p1', mid: 'm1' }) })).status).toBe(200);
  });
});

describe('the age is by the birth date too', () => {
  afterEach(() => { vi.useRealTimers(); });
  it.each([
    ['20, not marked', { birth_date: '2006-03-01' }, false],
    ['21 today', { birth_date: '2005-12-26' }, true],
    ['21 tomorrow', { birth_date: '2005-12-27' }, false],
    ['no birth date', { birth_date: null }, false],
    ['no birth date, and leads the pack', { birth_date: null, leads: true }, false],
    ['no birth date, and has the super user flag only', { birth_date: null, is_super_user: true }, false],
    ['no birth date, with a coach role', { birth_date: null, role: 'coach' }, true],
    ['no birth date, with an extra admin role', { birth_date: null, extra_roles: ['admin'] }, true],
    ['an adult by date, marked', { is_youth: true }, false],
  ])('%s', async (_n, { leads, ...row }: Record<string, unknown>, inRoom) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T10:00:00Z') });
    db.tables.athletes.push(person('kid', row));
    if (leads) db.tables.pack_leaders.push({ pack_id: 'p1', athlete_id: 'kid' });
    expect((await roster()).includes('kid')).toBe(inRoom);
    expect((await ownGroups(db.client as never, 'kid', ['p1'])).ids).toEqual(inRoom ? ['p1'] : []);
    on('native_pack_chat');
    as('coach', COACH);
    expect((await send.POST(req('POST', { groupId: 'p1', text: 'hi' }))).status).toBe(200);
    expect(pushed.includes('kid')).toBe(inRoom);
    as('kid');
    expect((await openNew()).status).toBe(inRoom ? 200 : 403);
    expect((await openOld()).status).toBe(inRoom ? 200 : 403);
    expect([...(rooms.get(ROOM) ?? [])].includes('kid')).toBe(inRoom);
  });
  it('the birth dates not read: refused, nobody is added', async () => {
    on('native_pack_chat');
    rooms.set(ROOM, new Set());
    broken = (q) => q.table === 'athletes' && !!q.columns?.includes('birth_date');
    await expect(roster()).rejects.toThrow('birth dates');
    expect([(await openNew()).status, (await openOld()).status, (await chat.GET(req('GET'))).status]).toEqual([500, 500, 500]);
    await syncGroupChats(db.client as never, ['p1']);
    expect(calls).toEqual([]);
  });
  it('a club of more than a thousand rows is read to its end', async () => {
    reset(SCHEMA, 1000);
    for (let i = 0; i < 1000; i++) db.tables.athletes.push(person(`a${String(i).padStart(4, '0')}`, { group_id: 'p2' }));
    db.tables.athletes.push(person('zed', { birth_date: null }));
    expect(await roster()).not.toContain('zed');
  });
});

describe('step 4: the older route', () => {
  it('opens the same room, with either switch', async () => {
    on('academy_pack_chat');
    const res = await openOld();
    expect(await res.json()).toEqual({ kind: 'pack', packId: 'p1', channelId: ROOM, cid: `messaging:${ROOM}`, members: expect.arrayContaining(['ann', 'bob', 'coach', 'boss']), viewerId: 'ann' });
    db.tables.feature_enablements.length = 0;
    expect((await openOld()).status).toBe(404);
    on('native_pack_chat');
    expect((await openOld()).status).toBe(200);
  });
  it('never puts back somebody who left, and refuses them; a move of a pack does not either', async () => {
    on('academy_pack_chat');
    db.tables.group_chat_mutes.push({ athlete_id: 'bob', group_id: 'p1', muted: false, muted_until: null, left_at: '2026-12-01T00:00:00Z' });
    expect((await (await openOld()).json()).members).not.toContain('bob');
    await move('ann', ['p1']);
    expect([...rooms.get(ROOM)!].sort()).toEqual(['ann', 'boss', 'coach']);
    as('bob');
    expect(await (await openOld()).json()).toMatchObject({ code: 'forbidden', left: true });
  });
  it('who left was not read: a move syncs nothing, the route refuses', async () => {
    on('academy_pack_chat');
    broken = (q) => q.table === 'group_chat_mutes';
    await move('ann', ['p1']);
    expect((await openOld()).status).toBe(403);
    expect(calls).toEqual([]);
  });
  it('somebody of another pack: 403, no pack: 404', async () => {
    on('academy_pack_chat');
    db.tables.athletes.push(person('eve', { group_id: 'p2' }));
    as('eve');
    expect((await openOld()).status).toBe(403);
    as('ann');
    expect((await old.POST(req('POST', { kind: 'pack', packId: 'nope' }))).status).toBe(404);
  });
});

describe('step 5: the server holds native_pack_chat', () => {
  const doors: Array<[string, () => Promise<Response>]> = [
    ['open', openNew],
    ['send', () => send.POST(req('POST', { groupId: 'p1', text: 'hi' }))],
    ['edit', () => send.PATCH(req('PATCH', { groupId: 'p1', messageId: 'm', text: 'hi' }))],
    ['delete', () => send.DELETE(req('DELETE', undefined, '?groupId=p1&messageId=m'))],
    ['read point', () => read.POST(req('POST', { groupId: 'p1' }))],
    ['search', () => search.GET(req('GET', undefined, '?groupId=p1&q=hello'))],
    ['photo links', () => photos.GET(req('GET', undefined, '?groupId=p1&messageIds=m'))],
    ['mute on/off', () => mute.PUT(req('PUT', { groupId: 'p1', muted: true }))],
    ['timed mute', () => mute.POST(req('POST', { groupId: 'p1', duration: '8h' }))],
    ['unmute', () => mute.DELETE(req('DELETE', undefined, '?groupId=p1'))],
    ['leave', () => leave.POST(req('POST', { groupId: 'p1' }))],
    ['come back', () => leave.DELETE(req('DELETE', undefined, '?groupId=p1'))],
    ['react', () => reactions.POST(req('POST', { groupId: 'p1', messageId: 'm', type: 'like' }))],
  ];
  it.each(doors)('%s: 404 without it, and Stream is not asked', async (_n, call) => {
    on('academy_pack_chat'); on('native_chat_mute'); on('chat_reactions'); // the other switches do not open it
    expect((await call()).status).toBe(404);
    expect(calls).toEqual([]);
    expect(db.tables.group_chat_mutes).toEqual([]);
  });
  it('the list and the counts are empty without it; not read is an error and not "you do not have it"', async () => {
    rooms.set(ROOM, new Set(['ann']));
    expect(await (await chat.GET(req('GET'))).json()).toEqual({ chats: [], unreadTotal: 0, left: [], streamError: null });
    expect(await (await unread.GET(req('GET'))).json()).toMatchObject({ byGroup: {}, total: 0 });
    on('native_pack_chat', 'squad', 'p1');
    expect((await (await chat.GET(req('GET'))).json()).chats).toHaveLength(1);
    expect((await (await unread.GET(req('GET'))).json()).byGroup).toEqual({ p1: expect.any(Number) });
    broken = (q) => q.table === 'feature_enablements';
    expect([(await chat.GET(req('GET'))).status, (await openNew()).status]).toEqual([500, 500]);
  });
  it('only people who have it are pushed', async () => {
    on('native_pack_chat', 'athlete', 'ann'); on('native_pack_chat', 'role', 'coach');
    expect((await send.POST(req('POST', { groupId: 'p1', text: 'hi' }))).status).toBe(200);
    expect(pushed).toEqual(['coach']);
    pushed.length = 0;
    on('native_pack_chat', 'club'); on('native_pack_chat', 'athlete', 'bob', false);
    await send.POST(req('POST', { groupId: 'p1', text: 'hi' }));
    expect(pushed.sort()).toEqual(['boss', 'coach']);
  });
});

describe('only people who have the chat are in the room', () => {
  const inRoom = () => [...(rooms.get(ROOM) ?? [])].sort();
  it('one person has it: opening and writing put nobody else in, list nobody else and push nobody', async () => {
    on('native_pack_chat', 'athlete', 'ann');
    expect((await send.POST(req('POST', { groupId: 'p1', text: 'hi' }))).status).toBe(200);
    expect((await (await openNew()).json()).members).toEqual(['ann']);
    expect((await (await openOld()).json()).members).toEqual(['ann']);
    expect(inRoom()).toEqual(['ann']);
    expect(pushed).toEqual([]);
  });
  it('the older switch opens a screen too, so its people are in; a personal "off" is not put in', async () => {
    on('native_pack_chat', 'athlete', 'ann'); on('academy_pack_chat', 'role', 'coach');
    await openNew();
    expect(inRoom()).toEqual(['ann', 'coach']);
    on('native_pack_chat'); on('native_pack_chat', 'athlete', 'bob', false);
    await openNew();
    expect(inRoom()).toEqual(['ann', 'boss', 'coach']);
  });
  it('switched on for the rest: they come in at the next open, also right after the last one', async () => {
    on('native_pack_chat', 'athlete', 'ann');
    await openNew();
    on('native_pack_chat');
    await openNew();
    expect(inRoom()).toEqual(['ann', 'bob', 'boss', 'coach']);
  });
  it('somebody of the pack has it: a move puts in only them and the person who moved', async () => {
    on('native_pack_chat', 'athlete', 'bob');
    await move('ann', ['p1']);
    expect(inRoom()).toEqual(['ann', 'bob']);
  });
  it('the switches of the others not read: refused, nobody is put in and nobody is taken out', async () => {
    on('native_pack_chat');
    rooms.set(ROOM, new Set(['ann', 'gone']));
    let asked = 0;
    broken = (q) => q.table === 'feature_enablements' && ++asked > 1; // the first read is the caller's own
    expect((await openNew()).status).toBe(500);
    broken = (q) => q.table === 'feature_enablements';
    await syncGroupChats(db.client as never, ['p1']);
    expect(calls).toEqual([]);
    expect(inRoom()).toEqual(['ann', 'gone']);
  });
});

describe('a room that is in use keeps its people', () => {
  const inRoom = () => [...(rooms.get(ROOM) ?? [])].sort();
  beforeEach(() => {
    db.tables.athletes.push(person('kid', { is_youth: true }), person('moved', { group_id: 'p2' }));
    rooms.set(ROOM, new Set(['ann', 'bob', 'boss', 'coach']));
  });
  it('switches off, an adult moves: the same calls as always, into the new room and out of the old one', async () => {
    rooms.get(ROOM)!.add('moved');
    rooms.set('academy-pack-p2', new Set(['boss', 'coach']));
    expect(await move('moved', ['p1', 'p2'])).toBe(true);
    // What the version before the switch was held here does for this move, call by call.
    expect(calls).toEqual([`add ${ROOM}`, `remove ${ROOM}`, 'add academy-pack-p2']);
    expect(added).toEqual([['ann', 'bob', 'boss', 'coach'], ['boss', 'coach', 'moved']]);
    expect(inRoom()).toEqual(['ann', 'bob', 'boss', 'coach']);
    expect([...rooms.get('academy-pack-p2')!].sort()).toEqual(['boss', 'coach', 'moved']);
  });
  it.each([['under 21', { is_youth: true }], ['with no birth date', { birth_date: null }]])('switches off, somebody %s moves: out of the old room, not into the new one', async (_n, row) => {
    db.tables.athletes.push(person('young', { group_id: 'p2', ...row }));
    rooms.get(ROOM)!.add('young');
    rooms.set('academy-pack-p2', new Set(['boss', 'coach', 'moved']));
    await move('young', ['p1', 'p2']);
    expect(inRoom()).toEqual(['ann', 'bob', 'boss', 'coach']);
    expect([...rooms.get('academy-pack-p2')!].sort()).toEqual(['boss', 'coach', 'moved']);
  });
  it('switches off, somebody else moves: the under-21 and the undated who are in stay; opened with the switch on, they go, in that room only', async () => {
    db.tables.athletes.push(person('undated', { birth_date: null }), person('kid2', { group_id: 'p2', is_youth: true }));
    rooms.get(ROOM)!.add('kid').add('undated').add('moved');
    rooms.set('academy-pack-p2', new Set(['kid2']));
    await move('moved', ['p1', 'p2']);
    expect(inRoom()).toEqual(['ann', 'bob', 'boss', 'coach', 'kid', 'undated']);
    expect((await openNew()).status).toBe(404); // the switch is off: refused, and nothing changes
    expect(inRoom()).toContain('undated');
    on('native_pack_chat', 'athlete', 'ann');
    await openNew();
    expect(inRoom()).toEqual(['ann', 'bob', 'boss', 'coach']);
    expect([...rooms.get('academy-pack-p2')!]).toContain('kid2');
  });
  it.each([['the new screen', 'native_pack_chat', () => openNew()], ['the older one', 'academy_pack_chat', () => openOld()]])('one person tries %s: nobody of the pack is taken out, and only they are listed and pushed', async (_n, feature, open) => {
    on(feature, 'athlete', 'ann');
    rooms.get(ROOM)!.add('kid').add('moved');
    expect((await (await open()).json()).members).toEqual(['ann']);
    expect(inRoom()).toEqual(['ann', 'bob', 'boss', 'coach']);
    if (feature === 'native_pack_chat') expect((await send.POST(req('POST', { groupId: 'p1', text: 'hi' }))).status).toBe(200);
    expect(pushed).toEqual([]);
  });
  it('somebody without the switch leaves the pack right after an open: the next open takes them out', async () => {
    on('native_pack_chat', 'athlete', 'ann');
    await openNew();
    db.tables.athletes.find((a) => a.id === 'bob')!.group_id = 'p2';
    await openNew();
    expect(inRoom()).toEqual(['ann', 'boss', 'coach']);
  });
  it('a moment: the under-21 is out before it is posted; not able to take them out, nothing is posted', async () => {
    on('native_pack_chat', 'athlete', 'ann');
    db.tables.pack_moments.push({ id: 'm1', pack_id: 'p1', kind: 'x', body: 'hi', send_at: null, sent_at: null, ready_by: null });
    const go = async () => (await moment.POST(req('POST'), { params: Promise.resolve({ id: 'p1', mid: 'm1' }) })).status;
    rooms.get(ROOM)!.add('kid');
    stuck = true;
    expect(await go()).toBe(502);
    expect(calls).not.toContain(`send ${ROOM}`);
    stuck = false;
    expect(await go()).toBe(200);
    expect(calls.indexOf(`remove ${ROOM}`)).toBeLessThan(calls.indexOf(`send ${ROOM}`));
    expect(inRoom()).toEqual(['ann', 'bob', 'boss', 'coach']);
  });
  it('more than a hundred at once: in parts, in and out', async () => {
    on('native_pack_chat');
    for (let i = 0; i < 130; i++) { db.tables.athletes.push(person(`r${i}`)); rooms.get(ROOM)!.add(`gone${i}`); }
    expect((await openNew()).status).toBe(200);
    expect(calls).toEqual([`add ${ROOM}`, `add ${ROOM}`, `remove ${ROOM}`, `remove ${ROOM}`]);
    expect(rooms.get(ROOM)!.size).toBe(134);
  });
});

describe('the next open puts the room right', () => {
  const inRoom = () => [...(rooms.get(ROOM) ?? [])].sort();
  const ALL = ['ann', 'bob', 'boss', 'coach'];
  const born = (id: string, birth_date: string | null) => { db.tables.athletes.find((a) => a.id === id)!.birth_date = birth_date; };
  const leftChat = (id: string) => db.tables.group_chat_mutes.push({ athlete_id: id, group_id: 'p1', muted: false, muted_until: null, left_at: '2026-12-01T00:00:00Z' });
  const sendMoment = async (id: string) => {
    db.tables.pack_moments.push({ id, pack_id: 'p1', kind: 'x', body: 'hi', send_at: null, sent_at: null, ready_by: null });
    return (await moment.POST(req('POST'), { params: Promise.resolve({ id: 'p1', mid: id }) })).status;
  };
  it('a removal failed: the same answer, one try per open, and the next open takes them out; a clean room is left alone', async () => {
    on('native_pack_chat');
    db.tables.athletes.push(person('kid', { is_youth: true }));
    rooms.set(ROOM, new Set([...ALL, 'kid']));
    stuck = true;
    const first = await openNew();
    expect(first.status).toBe(200);
    expect(calls).toEqual([`add ${ROOM}`]);
    expect(inRoom()).toContain('kid');
    stuck = false;
    const second = await openNew();
    expect([second.status, await second.json()]).toEqual([200, await first.json()]);
    expect(inRoom()).toEqual(ALL);
    calls.length = 0;
    await openNew();
    await openNew();
    expect(calls).toEqual([]);
  });
  it('no birth date, then an adult one: out, and back at the next open, each time', async () => {
    on('native_pack_chat');
    await openNew();
    for (let i = 0; i < 2; i++) {
      born('bob', null);
      await openNew();
      expect(inRoom()).toEqual(['ann', 'boss', 'coach']);
      born('bob', '1990-01-01');
      await openNew();
      expect(inRoom()).toEqual(ALL);
    }
  });
  it('taken out by a moment: back at the next open, or with the next moment', async () => {
    on('native_pack_chat');
    await openNew();
    born('bob', null);
    expect(await sendMoment('m1')).toBe(200);
    expect(inRoom()).toEqual(['ann', 'boss', 'coach']);
    born('bob', '1990-01-01');
    await openNew();
    expect(inRoom()).toEqual(ALL);
    born('bob', null);
    await sendMoment('m2');
    born('bob', '1990-01-01');
    expect(await sendMoment('m3')).toBe(200);
    expect(inRoom()).toEqual(ALL);
  });
  it('a moment that took nobody out does not make the next open sync again', async () => {
    on('native_pack_chat');
    await openNew();
    await sendMoment('m1');
    calls.length = 0;
    await openNew();
    expect(calls).toEqual([]);
  });
  it.each<[string, () => void]>([
    ['the date says under 21', () => born('bob', '2015-01-01')],
    ['they left the chat', () => { born('bob', '1990-01-01'); leftChat('bob'); }],
    ['they are of another pack now', () => { born('bob', '1990-01-01'); db.tables.athletes.find((a) => a.id === 'bob')!.group_id = 'p2'; }],
    ['still no date', () => {}],
    ['the chat is not switched on for them', () => { born('bob', '1990-01-01'); on('native_pack_chat', 'athlete', 'bob', false); }],
  ])('stays out: %s', async (_n, change) => {
    on('native_pack_chat');
    born('bob', null);
    rooms.set(ROOM, new Set(ALL));
    await openNew();
    expect(inRoom()).toEqual(['ann', 'boss', 'coach']);
    change();
    await openNew();
    await sendMoment('m1');
    expect(inRoom()).toEqual(['ann', 'boss', 'coach']);
  });
  it('switches off: a date that is saved changes nothing', async () => {
    rooms.set(ROOM, new Set(['ann', 'boss', 'coach']));
    born('bob', null);
    expect((await openNew()).status).toBe(404);
    born('bob', '1990-01-01');
    expect([(await openNew()).status, (await openOld()).status, await sendMoment('m1')]).toEqual([404, 404, 422]);
    expect(calls).toEqual([]);
    expect(inRoom()).toEqual(['ann', 'boss', 'coach']);
  });
});

describe('leaving the club and coming back', () => {
  beforeEach(() => { on('removed_member_chat_closes'); });
  const inRoom = () => (rooms.get(ROOM)?.has('bob') ?? false);
  const bob = () => db.tables.athletes.find((a) => a.id === 'bob')!;
  const goes = async () => { bob().status = 'removed'; expect(await endChatSession('bob', db.client as never)).toBe(true); expect(inRoom()).toBe(false); };
  const ROLES: Array<[string, string[]]> = [['a member', []], ['with a role that is still on the row', ['academy_manager']]];

  it.each(ROLES)('%s: no open, sync or pack move puts them back', async (_n, extra_roles) => {
    on('native_pack_chat');
    bob().extra_roles = extra_roles;
    await openNew();
    expect(inRoom()).toBe(true);
    await goes();
    added.length = 0; written.length = 0;
    await openNew();
    await openNew();
    await openOld();
    await syncGroupChats(db.client as never, ['p1', 'p2']);
    await move('ann', ['p1', 'p2']);
    await move('bob', ['p2', 'p1']);
    expect(added.length).toBeGreaterThan(0);
    expect(added.flat()).not.toContain('bob');
    expect(written).not.toContain('bob');
    expect(inRoom()).toBe(false);
  });
  it.each(ROLES.flatMap(([n, r]) => [[n, 'nobody opened it meanwhile', r, 0], [n, 'it was opened meanwhile', r, 2]] as Array<[string, string, string[], number]>))('%s, %s: back in the room at the next open', async (_n, _m, extra_roles, opens) => {
    on('native_pack_chat');
    bob().extra_roles = extra_roles;
    await openNew();
    await goes();
    for (let i = 0; i < opens; i++) await openNew();
    bob().status = 'active';
    as('bob');
    expect((await openNew()).status).toBe(200);
    expect(inRoom()).toBe(true);
    calls.length = 0;
    await openNew();
    expect(calls).toEqual([]); // and the memo works again
  });
  it('a pack move writes nobody under 21 to Stream', async () => {
    on('native_pack_chat');
    db.tables.athletes.push(person('kid', { is_youth: true }));
    await move('ann', ['p1']);
    expect(written).toContain('ann');
    expect(written).not.toContain('kid');
  });
});

describe('step 6: somebody else\'s words are removed by an admin only', () => {
  const OLD = '2026-01-01T00:00:00Z';
  const put = (id: string, author: string, room = ROOM, created_at = OLD) => messages.set(id, { id, cid: `messaging:${room}`, type: 'regular', created_at, user: { id: author } });
  const del = (id: string) => send.DELETE(req('DELETE', undefined, `?groupId=p1&messageId=${id}`));
  it.each([
    ['a coach, a runner\'s message', 'coach', COACH, 'ann', 403],
    ['a coach, their own old message, as before', 'coach', COACH, 'coach', 200],
    ['an admin, a runner\'s message', 'boss', ADMIN, 'ann', 200],
    ['a coach who also holds admin', 'coach', { ...COACH, roles: ['coach', 'admin'] }, 'ann', 200],
    ['the super user', 'boss', { isSuperUser: true }, 'ann', 200],
    ['a runner, another runner\'s', 'ann', {}, 'bob', 403],
  ])('%s', async (_n, id, who, author, status) => {
    on('native_pack_chat');
    put('m', author);
    as(id, who);
    expect((await del('m')).status).toBe(status);
    expect(calls.includes('delete m')).toBe(status === 200);
  });

  const REPORT = '11111111-1111-4111-8111-111111111111';
  const hide = (target_type: string) => {
    db.tables.content_reports.push({ id: REPORT, target_type, target_id: 'm', status: 'open', created_at: OLD });
    return reports.POST(req('POST', { reportId: REPORT, action: 'hide' }));
  };
  it.each([
    ['a coach, a pack message', COACH, 'group_chat_message', ROOM, 403],
    ['a coach, a pack message reported as a run chat one', COACH, 'run_chat_message', ROOM, 403],
    ['a coach, a run chat message, as before', COACH, 'run_chat_message', 'run-1', 200],
    ['a coach, an academy message, as before', COACH, 'academy_message', 'academy-ann', 200],
    ['an admin, a pack message', ADMIN, 'group_chat_message', ROOM, 200],
  ])('hide on a report: %s', async (_n, who, type, room, status) => {
    put('m', 'ann', room);
    as('coach', who);
    expect((await hide(type)).status).toBe(status);
    expect(calls.includes('delete m')).toBe(status === 200);
    expect(db.tables.content_reports[0].status).toBe(status === 200 ? 'actioned' : 'open');
  });
  it('hide: gone from Stream is still closed; Stream not answering hides nothing', async () => {
    as('coach', COACH);
    expect((await hide('run_chat_message')).status).toBe(200);
    db.tables.content_reports.length = 0; calls.length = 0; streamDown = true;
    expect((await hide('run_chat_message')).status).toBe(500);
    expect(calls).toEqual([]);
  });
});

describe('the one-time clean-up', () => {
  const run = async (argv: string[], answer = '') => {
    const lines: string[] = [];
    const code = await runPackChatSyncCli({ db: db.client as never, stream: stream as never, argv, log: (l) => { lines.push(l); }, ask: async () => answer });
    return { code, text: lines.join('\n') };
  };
  beforeEach(() => {
    on('native_pack_chat');
    db.tables.athletes.push(person('kid', { is_youth: true }), person('gone', { status: 'removed' }));
    db.tables.group_chat_mutes.push({ athlete_id: 'bob', group_id: 'p1', muted: false, muted_until: null, left_at: '2026-12-01T00:00:00Z' });
    rooms.set(ROOM, new Set(['ann', 'bob', 'kid', 'gone', 'coach']));
  });
  it('a dry run prints counts, no id and no name, and changes nothing', async () => {
    const { code, text } = await run([]);
    expect(code).toBe(0);
    expect(text).toContain('packs: 2 | chat never opened: 1 | not read, left alone: 0');
    expect(text).toContain('to take out: 3 in 1 chats | under 21 or no birth date: 1 | left the chat: 1 | no longer in the pack: 1');
    expect(text).toContain('not by this script): 1');
    expect(text).not.toMatch(/ann|bob|kid|gone|coach|p1/);
    expect(calls).toEqual([]);
  });
  it('somebody of the pack without the chat is counted and stays; the switches not read: that chat is left alone', async () => {
    on('native_pack_chat', 'athlete', 'coach', false);
    const { text } = await run([]);
    expect(text).toContain('to take out: 3 in 1 chats');
    expect(text).toContain('in the room without the chat, they stay: 1');
    broken = (q) => q.table === 'feature_enablements';
    expect((await run([])).text).toContain('not read, left alone: 1');
  });
  it('--execute takes them out only after the count is typed, and adds nobody', async () => {
    expect((await run(['--execute'], 'yes')).code).toBe(2);
    expect(calls).toEqual([]);
    expect((await run(['--execute'], '3')).code).toBe(0);
    expect([...rooms.get(ROOM)!].sort()).toEqual(['ann', 'coach']);
    expect(rooms.has('academy-pack-p2')).toBe(false);
  });
  it('not read in full: that chat is left alone; who is under 21 not read: nothing at all', async () => {
    broken = (q) => q.table === 'pack_leaders';
    expect((await run(['--execute'], '3')).code).toBe(1);
    broken = (q) => q.filters.includes('role=eq.u21');
    expect((await run(['--execute'], '3')).text).toBe('Not read in full. Nothing was changed.');
    broken = () => false;
    expect((await run(['--exeucte'])).code).toBe(1);
    expect(calls).toEqual([]);
  });
});
