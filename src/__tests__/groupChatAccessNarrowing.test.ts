import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * Q-097 — EXPOSURE CHANGE (narrowing), 16.12. Every route that reads a group chat answers the
 * same three questions the chat itself does: on the roster? inside a closed-world caller's scope
 * (test account / U21 youth)? not LEFT? Before, search, photo URLs, the read point and the unread
 * counts asked only the first, so a member who left still searched the room and fetched its
 * photos, and a scoped caller could search a group the list never showed them.
 */

const ME = uid();
const OTHER = uid();
const GROUP = uid();
const DEMO_GROUP = uid();

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/group-chat/switch', () => ({ hasPackChat: async () => true, havePackChat: async (_db: unknown, ids: string[]) => new Set(ids), withPackChat: async (_db: unknown, roster: unknown) => roster })); // on for everybody; packChatDoors.test.ts holds the switch
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r) }));

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

/** null = a real member (no scope); a set = a test/youth caller's closed world. */
let scope: Set<string> | null = null;
vi.mock('@/lib/athletes/test-caller-scope', () => ({
  callerVisibility: async () => ({ scope: scope ? { athleteIds: new Set(), groupIds: scope } : null, hidden: new Set(), sees: () => true }),
}));

const rooms: Record<string, string[]> = {};
vi.mock('@/lib/group-chat/server', () => ({
  groupChannelId: (g: string) => `pack-${g}`,
  groupChatMembers: async (_db: unknown, g: string) => (rooms[g] ? { ids: rooms[g], complete: true } : null),
  ensureGroupChannel: async () => ({ channel: {}, id: 'x', cid: 'messaging:x' }),
  visibleChatGroups: async (_db: unknown, c: { athleteId: string | null }) => ({
    error: null,
    groups: Object.keys(rooms).filter((g) => c.athleteId && rooms[g].includes(c.athleteId)).map((id) => ({ id, name: id })),
  }),
}));
const search = vi.fn(async () => ({ results: [], next: null }));
const markRead = vi.fn(async () => ({}));
const getMessage = vi.fn(async () => ({ message: null }));
const queryChannels = vi.fn(async (f: { id: { $in: string[] } }) => f.id.$in.map((id) => ({
  id, state: { read: {} }, countUnread: () => 3, data: {},
})));
vi.mock('@/lib/stream/server', () => ({
  CHANNEL_TYPE: 'messaging',
  getStreamServerClient: () => ({ search, getMessage, queryChannels, channel: () => ({ markRead }) }),
}));
vi.mock('@/lib/group-chat/photos-server', () => ({
  signChatPhotos: async () => [], storeChatPhoto: async () => ({}), renderChatPhoto: async () => ({}),
}));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => ({ subscriptions: 0, delivered: 0 }) }));

const searchRoute = await import('@/app/api/group-chat/search/route');
const readRoute = await import('@/app/api/group-chat/read/route');
const photosRoute = await import('@/app/api/group-chat/photos/route');
const unreadRoute = await import('@/app/api/group-chat/unread/route');
const chatRoute = await import('@/app/api/group-chat/route');
const { decideChatAccess } = await import('@/lib/group-chat/access');

const as = (athleteId: string) => resolveVerifiedCaller.mockResolvedValue({
  denied: null, caller: { athleteId, isStaff: false, isSuperUser: false, email: 'x@y', role: 'runner' },
});
const req = (url: string, method = 'GET', body?: unknown) =>
  new Request(`http://x${url}`, { method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) });
const leave = (athleteId: string, groupId: string) => db.tables.group_chat_mutes.push({
  athlete_id: athleteId, group_id: groupId, muted: false, muted_until: null, left_at: new Date().toISOString(),
});

beforeEach(() => {
  db = createMemoryDb({ schema: {
    group_chat_mutes: ['athlete_id', 'group_id', 'created_at', 'muted', 'muted_until', 'left_at', 'updated_at'],
    groups: ['id', 'name'], athletes: ['id', 'name', 'group_id'], pack_leaders: ['pack_id', 'athlete_id'],
  } });
  db.tables.groups.push({ id: GROUP, name: 'G' }, { id: DEMO_GROUP, name: 'Demo' });
  rooms[GROUP] = [ME, OTHER];
  rooms[DEMO_GROUP] = [ME, OTHER];
  scope = null;
  as(ME);
  for (const f of [search, markRead, getMessage, queryChannels]) f.mockClear();
});

describe('decideChatAccess (the one rule)', () => {
  const base = { groupId: GROUP, callerId: ME, roster: [ME, OTHER], scopeGroupIds: null, left: new Set<string>() };
  it('lets a member in', () => expect(decideChatAccess(base)).toBeNull());
  it('404 for no group, 403 off the roster', () => {
    expect(decideChatAccess({ ...base, roster: null })?.status).toBe(404);
    expect(decideChatAccess({ ...base, roster: [OTHER] })?.status).toBe(403);
  });
  it('403 outside a scoped caller\'s world', () => {
    expect(decideChatAccess({ ...base, scopeGroupIds: new Set([DEMO_GROUP]) })).toMatchObject({ status: 403 });
    expect(decideChatAccess({ ...base, groupId: DEMO_GROUP, scopeGroupIds: new Set([DEMO_GROUP]) })).toBeNull();
  });
  it('403 + left for a member who left', () => {
    expect(decideChatAccess({ ...base, left: new Set([ME]) })).toMatchObject({ status: 403, left: true });
  });
});

describe('a member who LEFT the chat', () => {
  beforeEach(() => leave(ME, GROUP));

  it('cannot search it (and Stream is never asked)', async () => {
    const res = await searchRoute.GET(req(`/api/group-chat/search?groupId=${GROUP}&q=hello`));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ left: true });
    expect(search).not.toHaveBeenCalled();
  });

  it('cannot fetch its photos', async () => {
    const res = await photosRoute.GET(req(`/api/group-chat/photos?groupId=${GROUP}&messageIds=m1`));
    expect(res.status).toBe(403);
    expect(getMessage).not.toHaveBeenCalled();
  });

  it('cannot move its read point', async () => {
    const res = await readRoute.POST(req('/api/group-chat/read', 'POST', { groupId: GROUP }));
    expect(res.status).toBe(403);
    expect(markRead).not.toHaveBeenCalled();
  });

  it('gets no unread count for it, and still gets the chats they stayed in', async () => {
    const body = await (await unreadRoute.GET(req('/api/group-chat/unread'))).json();
    expect(Object.keys(body.byGroup)).toEqual([DEMO_GROUP]);
  });

  it('cannot open it (unchanged)', async () => {
    expect((await chatRoute.POST(req('/api/group-chat', 'POST', { groupId: GROUP }))).status).toBe(403);
  });

  it('another member who stayed is unaffected', async () => {
    as(OTHER);
    expect((await searchRoute.GET(req(`/api/group-chat/search?groupId=${GROUP}&q=hello`))).status).toBe(200);
    expect((await readRoute.POST(req('/api/group-chat/read', 'POST', { groupId: GROUP }))).status).toBe(200);
  });
});

describe('a test-account / youth caller (closed-world scope)', () => {
  beforeEach(() => { scope = new Set([DEMO_GROUP]); });

  it('cannot search, read-mark, fetch photos of or open a group outside their world', async () => {
    expect((await searchRoute.GET(req(`/api/group-chat/search?groupId=${GROUP}&q=hello`))).status).toBe(403);
    expect((await photosRoute.GET(req(`/api/group-chat/photos?groupId=${GROUP}&messageIds=m1`))).status).toBe(403);
    expect((await readRoute.POST(req('/api/group-chat/read', 'POST', { groupId: GROUP }))).status).toBe(403);
    expect((await chatRoute.POST(req('/api/group-chat', 'POST', { groupId: GROUP }))).status).toBe(403);
    expect(search).not.toHaveBeenCalled();
    expect(markRead).not.toHaveBeenCalled();
  });

  it('still uses the chat inside their world', async () => {
    expect((await searchRoute.GET(req(`/api/group-chat/search?groupId=${DEMO_GROUP}&q=hello`))).status).toBe(200);
    expect((await readRoute.POST(req('/api/group-chat/read', 'POST', { groupId: DEMO_GROUP }))).status).toBe(200);
  });

  it('gets unread counts only for groups inside their world', async () => {
    const body = await (await unreadRoute.GET(req('/api/group-chat/unread'))).json();
    expect(Object.keys(body.byGroup)).toEqual([DEMO_GROUP]);
  });
});
