import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * Task 220 — timed mute / leave a group chat, on #305's `group_chat_mutes` (370 + 385's columns).
 * Identity is the JWT's; mute keeps you in the room but stops the push; leave takes you off
 * the list, out of Stream and off the push; everything fails open while 370/385 are unapplied.
 */

const ME = uid();
const OTHER = uid();
const THIRD = uid();
const GROUP = uid();
const STRANGER_GROUP = uid();

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/group-chat/switch', () => ({ hasPackChat: async () => true, havePackChat: async (_db: unknown, ids: string[]) => new Set(ids), withPackChat: async (_db: unknown, roster: unknown) => roster })); // on for everybody; packChatDoors.test.ts holds the switch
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
  // main's Roster shape ({ ids, complete }, #432)
  groupChatMembers: async (_db: unknown, g: string) => (rooms[g] ? { ids: rooms[g], complete: true } : null),
  ensureGroupChannel: async (_s: unknown, _db: unknown, g: string, roster: { ids: string[] }) => {
    ensureGroupChannel(g, roster.ids);
    return { channel: { sendMessage }, id: `pack-${g}`, cid: `messaging:pack-${g}`, clean: true };
  },
}));
vi.mock('@/lib/stream/server', () => ({
  CHANNEL_TYPE: 'messaging',
  getStreamServerClient: () => ({
    channel: () => ({ removeMembers, addMembers, sendMessage }),
    queryChannels: async () => [],
  }),
}));
const notifyAthlete = vi.fn(async (_o: { athleteId: string }) => ({ subscriptions: 1, delivered: 1 }));
vi.mock('@/lib/push', () => ({ notifyAthlete: (o: { athleteId: string }) => notifyAthlete(o) }));

const mute = await import('@/app/api/group-chat/mute/route');
const leave = await import('@/app/api/group-chat/leave/route');
const list = await import('@/app/api/group-chat/route');
const messages = await import('@/app/api/group-chat/messages/route');
const { muteUntil, isMutedAt, chatExclusions } = await import('@/lib/group-chat/mutes');

const as = (athleteId: string | null) => {
  resolveVerifiedCaller.mockResolvedValue({
    denied: null, caller: { athleteId, isStaff: false, isSuperUser: false, email: 'x@y', role: 'runner' },
  });
};
const json = (url: string, method: string, body?: unknown) =>
  new Request(`http://x${url}`, { method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) });

/** 'full' = 370 + 385, '370' = #305's table only, 'none' = neither. */
function seed(migrated: 'full' | '370' | 'none' = 'full') {
  const cols370 = ['athlete_id', 'group_id', 'created_at'];
  db = createMemoryDb({
    schema: {
      ...(migrated === 'full' ? { group_chat_mutes: [...cols370, 'muted', 'muted_until', 'left_at', 'updated_at'] } : {}),
      ...(migrated === '370' ? { group_chat_mutes: cols370 } : {}),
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
  it('8h / 1w from now, always = no end (NULL, like every 370 row); expired mutes read as not muted', () => {
    const now = new Date('2026-12-01T10:00:00Z');
    expect(muteUntil('8h', now)).toBe('2026-12-01T18:00:00.000Z');
    expect(muteUntil('1w', now)).toBe('2026-12-08T10:00:00.000Z');
    expect(muteUntil('always', now)).toBeNull();
    expect(isMutedAt({ muted: true, mutedUntil: '2026-12-01T09:59:59Z' }, now)).toBe(false);
    expect(isMutedAt({ muted: true, mutedUntil: null }, now)).toBe(true);
    expect(isMutedAt({ muted: false, mutedUntil: null }, now)).toBe(false);
    expect(isMutedAt(null, now)).toBe(false);
  });
});

describe('POST/DELETE /api/group-chat/mute', () => {
  it('mutes for the JWT caller only, ignoring any athlete id in the body', async () => {
    const res = await mute.POST(json('/api/group-chat/mute', 'POST', { groupId: GROUP, duration: '8h', athleteId: OTHER }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, muted: true });
    expect(db.tables.group_chat_mutes).toHaveLength(1);
    expect(db.tables.group_chat_mutes[0]).toMatchObject({ group_id: GROUP, athlete_id: ME });
  });

  it('rejects a bad duration, an unknown group and a group the caller is not in', async () => {
    expect((await mute.POST(json('/api/group-chat/mute', 'POST', { groupId: GROUP, duration: '3d' }))).status).toBe(400);
    expect((await mute.POST(json('/api/group-chat/mute', 'POST', { groupId: uid(), duration: '8h' }))).status).toBe(404);
    expect((await mute.POST(json('/api/group-chat/mute', 'POST', { groupId: STRANGER_GROUP, duration: '8h' }))).status).toBe(403);
    expect(db.tables.group_chat_mutes).toHaveLength(0);
  });

  it('unmute drops the row; a leave on the row survives the unmute', async () => {
    await mute.POST(json('/api/group-chat/mute', 'POST', { groupId: GROUP, duration: 'always' }));
    expect(db.tables.group_chat_mutes[0]).toMatchObject({ muted: true, muted_until: null, left_at: null });
    const res = await mute.DELETE(json(`/api/group-chat/mute?groupId=${GROUP}`, 'DELETE'));
    expect(await res.json()).toMatchObject({ ok: true, muted: false });
    expect(db.tables.group_chat_mutes).toHaveLength(0);

    await leave.POST(json('/api/group-chat/leave', 'POST', { groupId: GROUP }));
    await mute.POST(json('/api/group-chat/mute', 'POST', { groupId: GROUP, duration: '8h' }));
    await mute.DELETE(json(`/api/group-chat/mute?groupId=${GROUP}`, 'DELETE'));
    expect(db.tables.group_chat_mutes).toHaveLength(1);
    expect(db.tables.group_chat_mutes[0]).toMatchObject({ muted: false, muted_until: null });
    expect(db.tables.group_chat_mutes[0].left_at).toBeTruthy();
  });

  it('answers 503 for timed mute and leave while 385 (or 370) is unapplied; DELETE still unmutes on 370', async () => {
    for (const m of ['370', 'none'] as const) {
      seed(m);
      expect((await mute.POST(json('/api/group-chat/mute', 'POST', { groupId: GROUP, duration: '8h' }))).status).toBe(503);
      expect((await leave.POST(json('/api/group-chat/leave', 'POST', { groupId: GROUP }))).status).toBe(503);
    }
    seed('370');
    db.tables.group_chat_mutes.push({ athlete_id: ME, group_id: GROUP });
    expect((await mute.DELETE(json(`/api/group-chat/mute?groupId=${GROUP}`, 'DELETE'))).status).toBe(200);
    expect(db.tables.group_chat_mutes).toHaveLength(0);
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
    db.tables.group_chat_mutes.push({ group_id: GROUP, athlete_id: OTHER, muted: true, muted_until: '2000-01-01T00:00:00Z', left_at: null });
    await messages.POST(json('/api/group-chat/messages', 'POST', { groupId: GROUP, text: 'שלום' }));
    expect(notifyAthlete.mock.calls.map(([o]) => o.athleteId).sort()).toEqual([OTHER, THIRD].sort());
  });

  it('a 370-era row (385 unapplied) is still an endless mute', async () => {
    seed('370');
    db.tables.group_chat_mutes.push({ group_id: GROUP, athlete_id: OTHER });
    await messages.POST(json('/api/group-chat/messages', 'POST', { groupId: GROUP, text: 'שלום' }));
    expect(notifyAthlete.mock.calls.map(([o]) => o.athleteId)).toEqual([THIRD]);
  });

  it('fails open with no table: everyone is pushed as before', async () => {
    seed('none');
    await messages.POST(json('/api/group-chat/messages', 'POST', { groupId: GROUP, text: 'שלום' }));
    expect(notifyAthlete).toHaveBeenCalledTimes(2);
    expect(await chatExclusions(db.client as never, GROUP, [ME])).toEqual({ muted: new Set(), left: new Set(), readFailed: false });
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
    // ...and the send does not put them back into the Stream channel (a send runs no membership sync at all).
    expect(ensureGroupChannel).not.toHaveBeenCalled();
    expect(addMembers).not.toHaveBeenCalled();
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

  it('the chat list flags a muted chat with its end time (null = always)', async () => {
    await mute.POST(json('/api/group-chat/mute', 'POST', { groupId: GROUP, duration: 'always' }));
    let l = await (await list.GET(json('/api/group-chat', 'GET'))).json();
    expect(l.chats.find((c: { groupId: string }) => c.groupId === GROUP)).toMatchObject({ muted: true, mutedUntil: null });
    const r = await (await mute.POST(json('/api/group-chat/mute', 'POST', { groupId: GROUP, duration: '8h' }))).json();
    l = await (await list.GET(json('/api/group-chat', 'GET'))).json();
    expect(l.chats.find((c: { groupId: string }) => c.groupId === GROUP)).toMatchObject({ muted: true, mutedUntil: r.mutedUntil });
    expect(r.mutedUntil).toEqual(expect.any(String));
  });
});
