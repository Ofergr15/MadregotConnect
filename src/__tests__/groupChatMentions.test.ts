import { beforeEach, describe, expect, it, vi } from 'vitest';

// @mentions in group chat: a mentioned member of the group gets the mention push, others the plain push,
// muted members nothing. The push transport is mocked (dry run) — nothing is sent.

const h = vi.hoisted(() => ({
  caller: { athleteId: 'a', isStaff: false, isSuperUser: false } as Record<string, unknown>,
  members: ['a', 'b', 'c', 'd'] as string[] | null,
  muted: [] as string[],
  messages: new Map<string, Record<string, unknown>>(),
  stream: {} as Record<string, ReturnType<typeof vi.fn>>,
  channel: {} as Record<string, ReturnType<typeof vi.fn>>,
  current: [] as string[],
}));

vi.mock('@/lib/group-chat/switch', () => ({ hasPackChat: async () => true, havePackChat: async (_db: unknown, ids: string[]) => new Set(ids), withPackChat: async (_db: unknown, roster: unknown) => roster })); // on for everybody; packChatDoors.test.ts holds the switch
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => {
      const q: Record<string, unknown> = {};
      for (const k of ['select', 'eq', 'in']) q[k] = () => q;
      q.maybeSingle = async () => ({ data: { name: 'x' } });
      q.then = (r: (v: unknown) => unknown) => r({ data: h.muted.map((athlete_id) => ({ athlete_id, id: 'g1', name: 'G' })), error: null });
      return q;
    },
  }),
}));
vi.mock('@/lib/packs/thread-server', () => ({ packThreadMembers: async () => (h.members ? { ids: h.members, complete: true } : null) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => undefined) }));
vi.mock('@/lib/stream/server', () => ({
  CHANNEL_TYPE: 'messaging',
  upsertStreamUsersFromAthletes: async () => undefined,
  getStreamServerClient: () => h.stream,
}));

import { groupChannelId } from '@/lib/group-chat/server';
import { POST } from '@/app/api/group-chat/messages/route';
import { notifyAthlete } from '@/lib/push';
import { mentionDisplayText, mentionedIds, routeGroupPush } from '@/lib/group-chat/logic';

const CID = `messaging:${groupChannelId('g1')}`;
const req = (method: string, body: unknown) => new Request('http://x/api/group-chat/messages', { method, body: JSON.stringify(body) });

beforeEach(() => {
  h.caller = { athleteId: 'a', isStaff: false, isSuperUser: false };
  h.members = ['a', 'b', 'c', 'd'];
  h.muted = [];
  vi.mocked(notifyAthlete).mockClear();
  h.current = [];
  h.messages = new Map([
    ['mine-0000', { id: 'mine-0000', cid: CID, user: { id: 'a' }, type: 'regular' }],
    ['theirs-000', { id: 'theirs-000', cid: CID, user: { id: 'b' }, type: 'regular' }],
    ['gone-00000', { id: 'gone-00000', cid: CID, user: { id: 'a' }, type: 'deleted', deleted_at: '2026-11-27' }],
    ['other-0000', { id: 'other-0000', cid: 'messaging:academy-a', user: { id: 'c' }, type: 'regular' }],
  ]);
  h.channel = {
    create: vi.fn(async () => ({})),
    addMembers: vi.fn(async () => ({})),
    removeMembers: vi.fn(async () => ({})),
    queryMembers: vi.fn(async () => ({ members: h.current.map((user_id) => ({ user_id })) })),
    sendMessage: vi.fn(async (m: { id?: string }) => ({ message: { id: m.id ?? 'new-id' } })),
  };
  h.stream = {
    channel: vi.fn(() => h.channel),
    getMessage: vi.fn(async (id: string) => ({ message: h.messages.get(id) })),
    partialUpdateMessage: vi.fn(async () => ({})),
    updateMessage: vi.fn(async () => ({})),
    queryChannels: vi.fn(async () => { throw new Error('Stream error: members a,b,c not allowed'); }),
  };
});


describe('mention rules', () => {
  it('only ids of members of this group count, once each', () => {
    const t = 'hi @[Bea](b) and @[Cy](c), also @[Out](zz) and again @[Bea](b)';
    expect(mentionedIds(t, ['a', 'b', 'c'])).toEqual(['b', 'c']);
    expect(mentionedIds('no mentions here @b', ['b'])).toEqual([]);
  });
  it('shows @Name in the push text', () => {
    expect(mentionDisplayText('hi @[Bea](b)!')).toBe('hi @Bea!');
  });
  it('routes: mention vs message; author and muted get nothing', () => {
    expect(routeGroupPush(['a', 'b', 'c', 'd'], 'a', new Set(['d']), ['b', 'd', 'a']))
      .toEqual({ mention: ['b'], message: ['c'] });
  });
});

describe('POST /api/group-chat/messages — mentions (dry-run push)', () => {
  const sent = () => vi.mocked(notifyAthlete).mock.calls.map(([o]) => [(o as { athleteId: string }).athleteId, (o as { kind: string }).kind]);

  it('a mentioned member gets the mention push, the rest the plain one', async () => {
    const res = await POST(req('POST', { groupId: 'g1', text: 'hey @[Bea](b)' }));
    expect(res.status).toBe(200);
    expect(sent().sort()).toEqual([['b', 'group_chat_mention'], ['c', 'group_chat_message'], ['d', 'group_chat_message']]);
  });

  it('a mention of someone outside the group pushes nobody extra', async () => {
    await POST(req('POST', { groupId: 'g1', text: 'hey @[Out](zz)' }));
    expect(sent().map(([id]) => id).sort()).toEqual(['b', 'c', 'd']);
    expect(sent().every(([, k]) => k === 'group_chat_message')).toBe(true);
  });

  it('a muted member gets nothing, even when mentioned', async () => {
    h.muted = ['b'];
    await POST(req('POST', { groupId: 'g1', text: 'hey @[Bea](b)' }));
    expect(sent().map(([id]) => id)).not.toContain('b');
  });

  it('the push text reads @Name, not the markup', async () => {
    await POST(req('POST', { groupId: 'g1', text: 'hey @[Bea](b)' }));
    const call = vi.mocked(notifyAthlete).mock.calls.find(([o]) => (o as { athleteId: string }).athleteId === 'b')![0] as { copy: (l: 'he' | 'en') => { title: string; body: string } };
    expect(call.copy('en').body).toBe('hey @Bea');
    expect(call.copy('en').title).toContain('mentioned you');
  });
});
