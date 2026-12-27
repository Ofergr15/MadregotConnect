import { beforeEach, describe, expect, it, vi } from 'vitest';

// S2: group chat as its own notification channel, behind group_chat_notif_kind (default off).
// Off must be byte-for-byte the old behaviour: pushes under `teammates`, no `group_chat` anywhere.
// The push transport is mocked — nothing is sent.

const h = vi.hoisted(() => ({
  caller: { athleteId: 'a', isStaff: false, isSuperUser: false } as Record<string, unknown>,
  members: ['a', 'b', 'c'] as string[] | null,
  flagOn: false,
  channel: {} as Record<string, ReturnType<typeof vi.fn>>,
  stream: {} as Record<string, ReturnType<typeof vi.fn>>,
}));

vi.mock('@/lib/group-chat/switch', () => ({ hasPackChat: async () => true, havePackChat: async (_db: unknown, ids: string[]) => new Set(ids), withPackChat: async (_db: unknown, roster: unknown) => roster })); // on for everybody; packChatDoors.test.ts holds the switch
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => {
      const q: Record<string, unknown> = {};
      for (const k of ['select', 'eq', 'in']) q[k] = () => q;
      q.maybeSingle = async () => ({ data: { name: 'x' } });
      q.then = (r: (v: unknown) => unknown) => r({ data: [], error: null });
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
vi.mock('@/lib/group-chat/notif-kind', async (orig) => ({
  ...(await orig<typeof import('@/lib/group-chat/notif-kind')>()),
  groupChatKindOn: async () => h.flagOn,
}));

import { POST } from '@/app/api/group-chat/messages/route';
import { notifyAthlete } from '@/lib/push';
import {
  CATEGORIES, categoriesFor, groupChatEnabled, isKindMuted, isPushCategoryMuted, kindCategory, KIND_CATEGORY,
} from '@/lib/notifications/prefs';
import { groupChatPushCategory } from '@/lib/group-chat/notif-kind';
import { styleKindFor } from '@/lib/notifications/history';
import { clearMutedUnread, type RawItem } from '@/lib/notifications/inbox';

const req = (body: unknown) => new Request('http://x/api/group-chat/messages', { method: 'POST', body: JSON.stringify(body) });

beforeEach(() => {
  h.caller = { athleteId: 'a', isStaff: false, isSuperUser: false };
  h.members = ['a', 'b', 'c'];
  h.flagOn = false;
  vi.mocked(notifyAthlete).mockClear();
  h.channel = {
    create: vi.fn(async () => ({})),
    addMembers: vi.fn(async () => ({})),
    removeMembers: vi.fn(async () => ({})),
    queryMembers: vi.fn(async () => ({ members: [] })),
    sendMessage: vi.fn(async (m: { id?: string }) => ({ message: { id: m.id ?? 'new-id' } })),
  };
  h.stream = {
    channel: vi.fn(() => h.channel),
    getMessage: vi.fn(async () => ({ message: null })),
    queryChannels: vi.fn(async () => { throw new Error('no'); }),
  };
});

const categories = () => vi.mocked(notifyAthlete).mock.calls.map(([o]) => [(o as { kind: string }).kind, (o as { category?: string }).category]);

describe('POST /api/group-chat/messages — which switch governs the push', () => {
  it('flag off: every push goes out under teammates, as before', async () => {
    const res = await POST(req({ groupId: 'g1', text: 'hi @[Bea](b)' }));
    expect(res.status).toBe(200);
    expect(categories().sort()).toEqual([['group_chat_mention', 'teammates'], ['group_chat_message', 'teammates']]);
  });

  it('flag on: the message and the mention go out under group_chat; kinds unchanged', async () => {
    h.flagOn = true;
    await POST(req({ groupId: 'g1', text: 'hi @[Bea](b)' }));
    expect(categories().sort()).toEqual([['group_chat_mention', 'group_chat'], ['group_chat_message', 'group_chat']]);
  });

  it('groupChatPushCategory', () => {
    expect(groupChatPushCategory(false)).toBe('teammates');
    expect(groupChatPushCategory(true)).toBe('group_chat');
  });
});

describe('prefs — group_chat is a channel only with the flag on', () => {
  it('off: CATEGORIES, KIND_CATEGORY and kindCategory are untouched', () => {
    expect(CATEGORIES).not.toContain('group_chat');
    expect(categoriesFor()).toBe(CATEGORIES);
    expect(KIND_CATEGORY.group_chat_message).toBeUndefined();
    expect(kindCategory('group_chat_message')).toBeUndefined();
    expect(kindCategory('like')).toBe('teammates');
    // never muted in the inbox while off, exactly as before
    expect(isKindMuted('group_chat_message', { teammates: false })).toBe(false);
  });

  it('on: the two chat kinds map to group_chat, nothing else moves', () => {
    const on = { groupChatKind: true };
    expect(categoriesFor(on)).toEqual([...CATEGORIES, 'group_chat']);
    expect(kindCategory('group_chat_message', on)).toBe('group_chat');
    expect(kindCategory('group_chat_mention', on)).toBe('group_chat');
    expect(kindCategory('like', on)).toBe('teammates');
  });

  it('unset group_chat inherits the effective teammates (saved, else staff-quiet baseline)', () => {
    expect(isPushCategoryMuted('group_chat', {}, false)).toBe(false);
    expect(isPushCategoryMuted('group_chat', { teammates: false }, false)).toBe(true);
    expect(isPushCategoryMuted('group_chat', {}, true)).toBe(true); // staff baseline: teammates off
    expect(isPushCategoryMuted('group_chat', { teammates: true }, true)).toBe(false);
    expect(isPushCategoryMuted('group_chat', null, false, 'admin')).toBe(true); // club account
  });

  it('an explicit group_chat value splits it from teammates', () => {
    expect(isPushCategoryMuted('group_chat', { teammates: false, group_chat: true }, false)).toBe(false);
    expect(isPushCategoryMuted('group_chat', { teammates: true, group_chat: false }, false)).toBe(true);
    expect(isPushCategoryMuted('teammates', { teammates: true, group_chat: false }, false)).toBe(false);
    expect(groupChatEnabled({ group_chat: true }, true)).toBe(true);
  });

  it('every plain category keeps its old rule', () => {
    expect(isPushCategoryMuted('coach', { coach: false })).toBe(true);
    expect(isPushCategoryMuted('plan_ready', {})).toBe(true); // opt-in
    expect(isPushCategoryMuted('teammates', {}, true)).toBe(true);
    expect(isPushCategoryMuted('management', null, false, 'admin')).toBe(false);
  });
});

describe('inbox — mute and icon', () => {
  const row = (kind: string): RawItem => ({ id: kind, kind, title: 'Dana · Pack A', body: 'training tomorrow?', url: '/chat/g1', sentAt: '2026-12-09', unread: true } as RawItem);

  it('off: a chat row stays unread for a member who muted teammates, and is styled by its text', () => {
    expect(clearMutedUnread([row('group_chat_message')], { teammates: false }, false)[0].unread).toBe(true);
    expect(styleKindFor(row('group_chat_message'))).toBe('workout');
  });

  it('on: the chat row answers to group_chat and gets its own icon', () => {
    const on = { groupChatKind: true };
    expect(clearMutedUnread([row('group_chat_message')], { teammates: false }, false, null, on)[0].unread).toBe(false);
    expect(clearMutedUnread([row('group_chat_message')], { teammates: false, group_chat: true }, false, null, on)[0].unread).toBe(true);
    expect(styleKindFor(row('group_chat_mention'), on)).toBe('groupChat');
    expect(styleKindFor(row('like'), on)).toBe('workout');
  });
});
