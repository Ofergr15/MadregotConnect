import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * Task 220 — mute a group chat / leave a group chat (migration 382).
 * Identity is the JWT's; mute keeps you in the room but stops the push; leave takes you off
 * the list, out of Stream and off the push; everything fails open while 370 is unapplied.
 */

const ME = uid();
const OTHER = uid();
const THIRD = uid();
const GROUP = uid();
const STRANGER_GROUP = uid();

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r) }));

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const rooms: Record<string, string[]> = {};
const ensureGroupChannel = vi.fn();
const sendMessage = vi.fn(async (m: { id?: string }) => ({ message: { id: m.id || 'm1' } }));
const removeMembers = vi.fn(async (_ids: string[]) => ({}));
const addMembers = vi.fn(async (_ids: string[]) => ({}));
vi.mock('@/lib/group-chat/server', () => ({
  groupChannelId: (g: string) => `pack-${g}`,
  groupChatMembers: async (_db: unknown, g: string) => rooms[g] ?? null,
  ensureGroupChannel: async (_s: unknown, _db: unknown, g: string, members: string[]) => {
    ensureGroupChannel(g, members);
    return { channel: { sendMessage }, id: `pack-${g}`, cid: `messaging:pack-${g}` };
  },
}));
vi.mock('@/lib/stream/server', () => ({
  CHANNEL_TYPE: 'messaging',
  getStreamServerClient: () => ({
    channel: () => ({ removeMembers, addMembers }),
    queryChannels: async () => [],
  }),
}));
const notifyAthlete = vi.fn(async (_o: { athleteId: string }) => ({ subscriptions: 1, delivered: 1 }));
vi.mock('@/lib/push', () => ({ notifyAthlete: (o: { athleteId: string }) => notifyAthlete(o) }));

const mute = await import('@/app/api/group-chat/mute/route');
const leave = await import('@/app/api/group-chat/leave/route');
const list = await import('@/app/api/group-chat/route');
const messages = await import('@/app/api/group-chat/messages/route');
const { muteUntil, isMutedAt, MUTE_FOREVER, chatExclusions } = await import('@/lib/group-chat/settings');

const as = (athleteId: string | null) => {
  resolveVerifiedCaller.mockResolvedValue({
    denied: null, caller: { athleteId, isStaff: false, isSuperUser: false, email: 'x@y', role: 'runner' },
  });
};
const json = (url: string, method: string, body?: unknown) =>
  new Request(`http://x${url}`, { method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) });

function seed(migrated = true) {
  db = createMemoryDb({
    schema: {
      ...(migrated ? { group_chat_member_settings: ['group_id', 'athlete_id', 'muted_until', 'left_at', 'updated_at'] } : {}),
      groups: ['id', 'name'],
      athletes: ['id', 'name', 'group_id'],
      pack_leaders: ['pack_id', 'athlete_id'],
    },
  });
  db.tables.groups.push({ id: GROUP, name: 'קבוצה 1' }, { id: STRANGER_GROUP, name: 'קבוצה 2' });
  db.tables.athletes.push({ id: ME, name: 'Me', group_id: GROUP }, { id: OTHER, name: 'Other', group_id: GROUP }, { id: THIRD, name: 'Third', group_id: GROUP });
  rooms[GROUP] = [ME, OTHER, THIRD];
  rooms[STRANGER_GROUP] = [uid()];
}

beforeEach(() => {
  seed(); as(ME);
  notifyAthlete.mockClear(); ensureGroupChannel.mockClear(); removeMembers.mockClear(); addMembers.mockClear();
});

describe('mute durations', () => {
  it('8h / 1w from now, always = the far-future sentinel; expired mutes read as not muted', () => {
    const now = new Date('2026-12-01T10:00:00Z');
    expect(muteUntil('8h', now)).toBe('2026-12-01T18:00:00.000Z');
    expect(muteUntil('1w', now)).toBe('2026-12-08T10:00:00.000Z');
    expect(muteUntil('always', now)).toBe(MUTE_FOREVER);
    expect(isMutedAt('2026-12-01T09:59:59Z', now)).toBe(false);
    expect(isMutedAt(MUTE_FOREVER, now)).toBe(true);
    expect(isMutedAt(null, now)).toBe(false);
  });
});

describe('POST/DELETE /api/group-chat/mute', () => {
  it('mutes for the JWT caller only, ignoring any athlete id in the body', async () => {
    const res = await mute.POST(json('/api/group-chat/mute', 'POST', { groupId: GROUP, duration: '8h', athleteId: OTHER }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, muted: true });
    expect(db.tables.group_chat_member_settings).toHaveLength(1);
    expect(db.tables.group_chat_member_settings[0]).toMatchObject({ group_id: GROUP, athlete_id: ME });
  });

  it('rejects a bad duration, an unknown group and a group the caller is not in', async () => {
    expect((await mute.POST(json('/api/group-chat/mute', 'POST', { groupId: GROUP, duration: '3d' }))).status).toBe(400);
    expect((await mute.POST(json('/api/group-chat/mute', 'POST', { groupId: uid(), duration: '8h' }))).status).toBe(404);
    expect((await mute.POST(json('/api/group-chat/mute', 'POST', { groupId: STRANGER_GROUP, duration: '8h' }))).status).toBe(403);
    expect(db.tables.group_chat_member_settings).toHaveLength(0);
  });

  it('unmute clears the mute and keeps the row (a leave on it would survive)', async () => {
    await mute.POST(json('/api/group-chat/mute', 'POST', { groupId: GROUP, duration: 'always' }));
    const res = await mute.DELETE(json(`/api/group-chat/mute?groupId=${GROUP}`, 'DELETE'));
    expect(await res.json()).toMatchObject({ ok: true, muted: false });
    expect(db.tables.group_chat_member_settings[0].muted_until).toBeNull();
  });

  it('answers 503 while migration 382 is unapplied', async () => {
    seed(false);
    expect((await mute.POST(json('/api/group-chat/mute', 'POST', { groupId: GROUP, duration: '8h' }))).status).toBe(503);
    expect((await leave.POST(json('/api/group-chat/leave', 'POST', { groupId: GROUP }))).status).toBe(503);
  });
});

describe('push respects the mute', () => {
  it('a muted member gets no push for that chat; the others still do', async () => {
    as(OTHER);
    await mute.POST(json('/api/group-chat/mute', 'POST', { groupId: GROUP, duration: '1w' }));
    as(ME);
    const res = await messages.POST(json('/api/group-chat/messages', 'POST', { groupId: GROUP, text: 'שלום' }));
    expect(res.status).toBe(200);
    expect(notifyAthlete.mock.calls.map(([o]) => o.athleteId)).toEqual([THIRD]);
  });

  it('an expired mute pushes again', async () => {
    db.tables.group_chat_member_settings.push({ group_id: GROUP, athlete_id: OTHER, muted_until: '2000-01-01T00:00:00Z', left_at: null });
    await messages.POST(json('/api/group-chat/messages', 'POST', { groupId: GROUP, text: 'שלום' }));
    expect(notifyAthlete.mock.calls.map(([o]) => o.athleteId).sort()).toEqual([OTHER, THIRD].sort());
  });

  it('fails open with no table: everyone is pushed as before', async () => {
    seed(false);
    await messages.POST(json('/api/group-chat/messages', 'POST', { groupId: GROUP, text: 'שלום' }));
    expect(notifyAthlete).toHaveBeenCalledTimes(2);
    expect(await chatExclusions(db.client as never, GROUP, [ME])).toEqual({ muted: new Set(), left: new Set() });
  });
});

describe('POST/DELETE /api/group-chat/leave', () => {
  it('leaving: off Stream, off the list (named in `left`), no push, can no longer post or open', async () => {
    as(OTHER);
    const res = await leave.POST(json('/api/group-chat/leave', 'POST', { groupId: GROUP }));
    expect(await res.json()).toMatchObject({ ok: true, left: true });
    expect(removeMembers).toHaveBeenCalledWith([OTHER]);

    const l = await (await list.GET(json('/api/group-chat', 'GET'))).json();
    expect(l.chats.map((c: { groupId: string }) => c.groupId)).not.toContain(GROUP);
    expect(l.left).toEqual([{ groupId: GROUP, name: 'קבוצה 1' }]);

    expect((await messages.POST(json('/api/group-chat/messages', 'POST', { groupId: GROUP, text: 'hi' }))).status).toBe(403);
    expect((await list.POST(json('/api/group-chat', 'POST', { groupId: GROUP }))).status).toBe(403);

    as(ME);
    await messages.POST(json('/api/group-chat/messages', 'POST', { groupId: GROUP, text: 'שלום' }));
    expect(notifyAthlete.mock.calls.map(([o]) => o.athleteId)).toEqual([THIRD]);
    // ...and the send does not put them back into the Stream channel.
    expect(ensureGroupChannel).toHaveBeenLastCalledWith(GROUP, [ME, THIRD]);
  });

  it('rejoining puts them back: list, Stream, push', async () => {
    as(OTHER);
    await leave.POST(json('/api/group-chat/leave', 'POST', { groupId: GROUP }));
    const res = await leave.DELETE(json(`/api/group-chat/leave?groupId=${GROUP}`, 'DELETE'));
    expect(await res.json()).toMatchObject({ ok: true, left: false });
    expect(addMembers).toHaveBeenCalledWith([OTHER]);
    const l = await (await list.GET(json('/api/group-chat', 'GET'))).json();
    expect(l.chats.map((c: { groupId: string }) => c.groupId)).toContain(GROUP);
    expect(l.left).toEqual([]);
  });

  it('a stranger cannot leave a group they are not in', async () => {
    expect((await leave.POST(json('/api/group-chat/leave', 'POST', { groupId: STRANGER_GROUP }))).status).toBe(403);
  });

  it('the chat list flags a muted chat with its end time', async () => {
    await mute.POST(json('/api/group-chat/mute', 'POST', { groupId: GROUP, duration: 'always' }));
    const l = await (await list.GET(json('/api/group-chat', 'GET'))).json();
    expect(l.chats.find((c: { groupId: string }) => c.groupId === GROUP)).toMatchObject({ muted: true, mutedUntil: MUTE_FOREVER });
  });
});
