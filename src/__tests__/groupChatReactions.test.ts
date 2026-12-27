import { beforeEach, describe, expect, it, vi } from 'vitest';
import { REACTIONS, isReactionType, optimisticChips, reactionChips, toggleAction } from '@/lib/group-chat/reactions';
import { threadLines } from '@/lib/group-chat/web';

// Task 304: group chat reactions. The route is the only writer (the server Stream client bypasses
// Stream's permissions), so it must gate: flag, member, message in THIS channel, not deleted, known type.

const h = vi.hoisted(() => ({
  caller: { athleteId: 'a', isStaff: false, isSuperUser: false } as Record<string, unknown>,
  members: ['a', 'b'] as string[] | null,
  flag: true,
  messages: new Map<string, Record<string, unknown>>(),
  channel: {} as Record<string, ReturnType<typeof vi.fn>>,
  stream: {} as Record<string, ReturnType<typeof vi.fn>>,
}));

// These stub dbs have no group_chat_mutes; answer the settings read as a clean "nobody left"
// (a FAILED read now denies — Q-097 fail closed — which groupChatAccessFailClosed.test.ts covers).
vi.mock('@/lib/group-chat/switch', () => ({ hasPackChat: async () => true, havePackChat: async (_db: unknown, ids: string[]) => new Set(ids), withPackChat: async (_db: unknown, roster: unknown) => roster })); // on for everybody; packChatDoors.test.ts holds the switch
vi.mock('@/lib/group-chat/mutes', async (o) => ({ ...(await o<object>()), chatExclusions: async () => ({ muted: new Set(), left: new Set(), readFailed: false }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: vi.fn(async () => h.flag) }));
vi.mock('@/lib/group-chat/server', async (orig) => ({
  ...(await orig<typeof import('@/lib/group-chat/server')>()),
  groupChatMembers: async () => (h.members ? { ids: h.members, complete: true } : null),
}));
vi.mock('@/lib/stream/server', () => ({ CHANNEL_TYPE: 'messaging', getStreamServerClient: () => h.stream }));

import { groupChannelId } from '@/lib/group-chat/server';
import { DELETE, POST } from '@/app/api/group-chat/reactions/route';

const CID = `messaging:${groupChannelId('g1')}`;
const post = (body: unknown) => POST(new Request('http://x/api/group-chat/reactions', { method: 'POST', body: JSON.stringify(body) }));
const del = (q: Record<string, string>) => DELETE(new Request(`http://x/api/group-chat/reactions?${new URLSearchParams(q)}`, { method: 'DELETE' }));

beforeEach(() => {
  h.caller = { athleteId: 'a', isStaff: false, isSuperUser: false };
  h.members = ['a', 'b'];
  h.flag = true;
  h.messages = new Map([
    ['m1', { id: 'm1', cid: CID, user: { id: 'b' }, type: 'regular' }],
    ['gone', { id: 'gone', cid: CID, user: { id: 'b' }, type: 'deleted', deleted_at: '2026-11-28' }],
    ['other', { id: 'other', cid: 'messaging:academy-a', user: { id: 'c' }, type: 'regular' }],
  ]);
  h.channel = {
    sendReaction: vi.fn(async () => ({})),
    deleteReaction: vi.fn(async () => ({})),
  };
  h.stream = {
    channel: vi.fn(() => h.channel),
    getMessage: vi.fn(async (id: string) => {
      if (!h.messages.has(id)) throw new Error('StreamChat error code 4: GetMessage failed with error: "message not found"');
      return { message: h.messages.get(id) };
    }),
  };
});

describe('POST /api/group-chat/reactions', () => {
  it('a member reacts as themself, on this group channel', async () => {
    const res = await post({ groupId: 'g1', messageId: 'm1', type: 'fire', user_id: 'b' });
    expect(res.status).toBe(200);
    expect(h.stream.channel).toHaveBeenCalledWith('messaging', groupChannelId('g1'));
    // The body's user_id is ignored: the reaction is always the JWT caller's.
    expect(h.channel.sendReaction).toHaveBeenCalledWith('m1', { type: 'fire', user_id: 'a' });
  });
  it('404 while chat_reactions is off (server-enforced)', async () => {
    h.flag = false;
    expect((await post({ groupId: 'g1', messageId: 'm1', type: 'like' })).status).toBe(404);
    expect(h.channel.sendReaction).not.toHaveBeenCalled();
  });
  it('403 for a non-member, 403 without an athlete identity', async () => {
    h.caller = { athleteId: 'z', isStaff: false, isSuperUser: false };
    expect((await post({ groupId: 'g1', messageId: 'm1', type: 'like' })).status).toBe(403);
    h.caller = { athleteId: null };
    expect((await post({ groupId: 'g1', messageId: 'm1', type: 'like' })).status).toBe(403);
    expect(h.channel.sendReaction).not.toHaveBeenCalled();
  });
  it('404 for an unknown group', async () => {
    h.members = null;
    expect((await post({ groupId: 'nope', messageId: 'm1', type: 'like' })).status).toBe(404);
  });
  it('400 for a free-form type or missing ids', async () => {
    expect((await post({ groupId: 'g1', messageId: 'm1', type: '<script>' })).status).toBe(400);
    expect((await post({ groupId: 'g1', messageId: 'm1' })).status).toBe(400);
    expect((await post({ groupId: 'g1', type: 'like' })).status).toBe(400);
    expect(h.channel.sendReaction).not.toHaveBeenCalled();
  });
  it('404 for a message from another chat or a missing one; 409 for a deleted one', async () => {
    expect((await post({ groupId: 'g1', messageId: 'other', type: 'like' })).status).toBe(404);
    expect((await post({ groupId: 'g1', messageId: 'ghost', type: 'like' })).status).toBe(404);
    expect((await post({ groupId: 'g1', messageId: 'gone', type: 'like' })).status).toBe(409);
    expect(h.channel.sendReaction).not.toHaveBeenCalled();
  });
  it('a Stream failure is a generic 500, never the raw error', async () => {
    h.channel.sendReaction.mockRejectedValueOnce(new Error('Stream error: secret detail'));
    const res = await post({ groupId: 'g1', messageId: 'm1', type: 'like' });
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('secret detail');
  });
});

describe('DELETE /api/group-chat/reactions', () => {
  it('takes back the caller’s own reaction only', async () => {
    const res = await del({ groupId: 'g1', messageId: 'm1', type: 'like' });
    expect(res.status).toBe(200);
    expect(h.channel.deleteReaction).toHaveBeenCalledWith('m1', 'like', 'a');
  });
  it('a reaction that is already gone is success (double tap)', async () => {
    h.channel.deleteReaction.mockRejectedValueOnce(new Error('reaction not found'));
    expect((await del({ groupId: 'g1', messageId: 'm1', type: 'like' })).status).toBe(200);
  });
  it('same gates as POST', async () => {
    h.flag = false;
    expect((await del({ groupId: 'g1', messageId: 'm1', type: 'like' })).status).toBe(404);
    h.flag = true;
    h.caller = { athleteId: 'z', isStaff: false, isSuperUser: false };
    expect((await del({ groupId: 'g1', messageId: 'm1', type: 'like' })).status).toBe(403);
    h.caller = { athleteId: 'a', isStaff: false, isSuperUser: false };
    expect((await del({ groupId: 'g1', messageId: 'm1', type: 'nope' })).status).toBe(400);
    expect((await del({ groupId: 'g1', messageId: 'other', type: 'like' })).status).toBe(404);
    expect(h.channel.deleteReaction).not.toHaveBeenCalled();
  });
});

describe('reaction chips (pure)', () => {
  it('knows only the fixed set', () => {
    expect(REACTIONS.map((r) => r.type)).toEqual(['like', 'love', 'fire', 'clap', 'haha', 'wow']);
    expect(isReactionType('like')).toBe(true);
    expect(isReactionType('custom')).toBe(false);
    expect(isReactionType(1)).toBe(false);
  });
  it('chips: known types, count > 0, picker order, mine marked', () => {
    const chips = reactionChips({ reaction_counts: { fire: 2, like: 1, bogus: 9, wow: 0 }, own_reactions: [{ type: 'fire' }] });
    expect(chips).toEqual([
      { type: 'like', emoji: '👍', count: 1, mine: false },
      { type: 'fire', emoji: '🔥', count: 2, mine: true },
    ]);
    expect(reactionChips(null)).toEqual([]);
    expect(reactionChips({ reaction_counts: { like: -3, love: Number.NaN } })).toEqual([]);
    // Own reaction not counted yet (stale counts): still shows as 1, mine.
    expect(reactionChips({ own_reactions: [{ type: 'clap' }] })).toEqual([{ type: 'clap', emoji: '👏', count: 1, mine: true }]);
  });
  it('toggle: add when not mine, remove when mine', () => {
    const chips = reactionChips({ reaction_counts: { like: 2, fire: 1 }, own_reactions: [{ type: 'fire' }] });
    expect(toggleAction(chips, 'like')).toBe('add');
    expect(toggleAction(chips, 'fire')).toBe('remove');
    expect(optimisticChips(chips, 'like')).toEqual([
      { type: 'like', emoji: '👍', count: 3, mine: true },
      { type: 'fire', emoji: '🔥', count: 1, mine: true },
    ]);
    expect(optimisticChips(chips, 'fire')).toEqual([{ type: 'like', emoji: '👍', count: 2, mine: false }]);
    expect(optimisticChips([], 'wow')).toEqual([{ type: 'wow', emoji: '😮', count: 1, mine: true }]);
  });
  it('the thread line carries the chips', () => {
    const [line] = threadLines([{ id: '1', user: { id: 'b' }, reaction_counts: { love: 3 }, own_reactions: [] }], 'a');
    expect(line.reactions).toEqual([{ type: 'love', emoji: '❤️', count: 3, mine: false }]);
    expect(threadLines([{ id: '2', user: { id: 'b' } }], 'a')[0].reactions).toEqual([]);
  });
});
