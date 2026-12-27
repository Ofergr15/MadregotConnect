// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

/** Read marks on the website and who turned them off (lib/chat-receipts.ts readersShownTo). Synthetic data only. */

type Prefs = Record<string, unknown> | null;
const s = vi.hoisted(() => ({
  prefs: {} as Record<string, Record<string, unknown> | null>, fail: false, asked: [] as string[][],
  me: 'me' as string | null, msgs: [] as unknown[], read: {} as Record<string, unknown>,
  message: {} as Record<string, unknown>, statusGot: null as Record<string, unknown> | null,
}));
const db = {
  from: (table: string) => {
    const q = {
      select: () => q,
      eq: () => q,
      maybeSingle: async () => ({ data: { id: 't1', name: 'T', is_academy: true, academy_coach_id: 'me' }, error: null }),
      in: async (_c: string, ids: string[]) => {
        s.asked.push(ids);
        return s.fail ? { data: null, error: { message: 'down' } } : { data: ids.filter((id) => id in s.prefs).map((id) => ({ id, notification_prefs: s.prefs[id] })), error: null };
      },
      then: (r: (v: unknown) => unknown) => Promise.resolve({ data: table === 'groups' ? [{ id: 'g1', name: 'G' }] : [], error: null }).then(r),
    };
    return q;
  },
};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: s.me } }) }));
vi.mock('@/lib/athletes/test-caller-scope', () => ({ callerVisibility: async () => ({ scope: null }) }));
vi.mock('@/lib/group-chat/mutes', () => ({ isMutedAt: () => false, settingsForMember: async () => new Map() }));
vi.mock('@/lib/group-chat/switch', () => ({ hasPackChat: async () => true, ANY_PACK_CHAT_SWITCH: 'x' }));
vi.mock('@/lib/youth/chat', () => ({ sharedYouthRead: () => ({}) }));
vi.mock('@/lib/group-chat/server', () => ({
  ensureGroupChannel: async () => ({ clean: true }), groupChannelId: (id: string) => `group-${id}`,
  groupChatMembers: async () => ({ ids: ['me', 'a', 'b'], complete: true }), ownGroups: async () => ({ ids: [], complete: true }),
}));
vi.mock('@/lib/academy/thread-server', () => ({ ensureAcademyThread: async () => ({ channelId: 'c', cid: 'messaging:c', members: [] }) }));
vi.mock('@/lib/academy/trainee-coaches', () => ({ coachIdsOf: async () => ['me'] }));
vi.mock('@/lib/stream/server', () => ({
  CHANNEL_TYPE: 'messaging',
  getStreamServerClient: () => ({ queryChannels: async () => [{ id: 'group-g1', countUnread: () => 3, state: { messages: s.msgs, read: s.read } }] }),
}));

const channel = {
  state: { messages: [] as unknown[], read: { t1: { last_read: '2026-12-21T09:00:00.000Z' } } },
  watch: async () => {}, markRead: async () => {}, stopWatching: async () => {}, on: () => ({ unsubscribe: () => {} }),
};
const client = { channel: () => channel };
const token = { data: { token: 't' }, failed: false };
vi.mock('@/lib/stream/client', () => ({ useStreamTokenState: () => token, useConnectedStreamClient: () => client }));
vi.mock('@/lib/api', async (o) => ({ ...(await o<object>()), apiHeaders: async () => ({}) }));
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: 't' } } }) } }) }));
const seen = vi.hoisted(() => ({ at: undefined as unknown }));
vi.mock('@/components/academy/ThreadTranscript', () => ({ ThreadTranscript: (p: { seenAt: unknown }) => { seen.at = p.seenAt; return null; } }));
// Stream's status is a stub that keeps what it was given: what it draws from is what counts here.
vi.mock('stream-chat-react', async () => {
  const { createContext, useContext } = await import('react');
  const C = createContext<Record<string, unknown> | null>(null);
  return {
    useChatContext: () => ({ client: { user: { id: 'me' } } }),
    useMessageContext: () => useContext(C) ?? s.message,
    MessageProvider: ({ value, children }: { value: Record<string, unknown>; children: ReactNode }) => <C.Provider value={value}>{children}</C.Provider>,
    MessageStatus: () => { s.statusGot = useContext(C); return null; },
  };
});

import { channelReadersShownTo, readersShownTo } from '@/lib/chat-receipts';
const { GET } = await import('@/app/api/group-chat/route');
const { POST: OPEN } = await import('@/app/api/academy/threads/route');
const { AcademyThreadPanel } = await import('@/components/academy/AcademyThreadPanel');
const { ReadMarksContext, RunChatMessageStatus } = await import('@/components/run-chat/RunChatMessageStatus');

const OFF: Prefs = { readReceipts: false };
const D = db as unknown as Parameters<typeof readersShownTo>[0];
const shown = async (viewer: string | null, ids: string[]) => [...await readersShownTo(D, viewer, ids)];
beforeEach(() => {
  s.prefs = { me: null, a: { coach: false }, b: { readReceipts: true }, t1: null }; s.fail = false; s.asked = []; s.me = 'me'; s.statusGot = null;
  s.msgs = [{ id: 'm', text: 'x', created_at: '2026-12-21T08:00:00.000Z', user: { id: 'me', name: 'Me' } }];
  s.read = { me: { last_read: '2026-12-21T08:00:00.000Z' }, a: { last_read: '2026-12-21T09:00:00.000Z' }, b: { last_read: '2026-12-20T09:00:00.000Z' } };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('readersShownTo', () => {
  it('nobody turned it off: everybody, also those with no row, and a viewer with none', async () => {
    const all = ['a', 'b', 'staff@example.test', 'aicoach', 'no-row'];
    expect(await shown('me', all)).toEqual(all);
    expect(await shown(null, all)).toEqual(all);
    expect(await shown('staff@example.test', all)).toEqual(all);
    expect(s.asked.flat().some((id) => id.includes('@') || id === 'aicoach')).toBe(false);
  });
  it('one of the two turned it off, or it could not be read: not shown', async () => {
    s.prefs.a = OFF; expect(await shown('me', ['a', 'b'])).toEqual(['b']);
    s.prefs = { me: OFF, a: null }; expect(await shown('me', ['a'])).toEqual([]);
    s.prefs = { me: null, a: null }; s.fail = true; expect(await shown('me', ['a'])).toEqual([]);
  });
  it('many people are asked about in parts', async () => {
    const many = Array.from({ length: 250 }, (_, i) => `p${i}`); s.prefs.p240 = OFF;
    expect(await shown('me', many)).toHaveLength(249);
    expect(s.asked.map((x) => x.length)).toEqual([100, 100, 51]);
  });
  it('a run chat: its members and the viewer; nobody when Stream does not say', async () => {
    type Ch = Parameters<typeof channelReadersShownTo>[1];
    const ch = { queryMembers: async () => ({ members: [{ user_id: 'a' }, { user_id: 'me' }] }) } as unknown as Ch;
    expect(await channelReadersShownTo(D, ch, 'me')).toEqual(['a', 'me']);
    s.prefs.me = OFF; expect(await channelReadersShownTo(D, ch, 'me')).toEqual([]);
    expect(await channelReadersShownTo(D, { queryMembers: async () => { throw new Error('down'); } } as unknown as Ch, 'me')).toEqual([]);
  });
});

describe('GET /api/group-chat: lastReadByOthers', () => {
  const chat = async () => ((await (await GET(new Request('http://x/'))).json()) as { chats: Array<{ lastReadByOthers: boolean | null; unread: number }>; unreadTotal: number });
  const mark = async () => (await chat()).chats[0].lastReadByOthers;
  it('nobody turned it off: as it was', async () => {
    expect(await mark()).toBe(true);
    s.read.a = { last_read: '2026-12-20T09:00:00.000Z' }; expect(await mark()).toBe(false);
    s.msgs = [{ id: 'm', text: 'x', created_at: '2026-12-21T08:00:00.000Z', user: { id: 'a', name: 'A' } }]; expect(await mark()).toBeNull();
  });
  it('turned off or not read: not known, and the unread count is the same', async () => {
    s.prefs.a = OFF; expect(await mark()).toBeNull();
    s.read.b = { last_read: '2026-12-21T09:00:00.000Z' }; expect(await mark()).toBe(true);
    s.prefs = { me: OFF, a: null, b: null }; expect(await mark()).toBeNull();
    s.prefs.me = null; s.fail = true;
    const j = await chat(); expect(j.chats[0]).toMatchObject({ lastReadByOthers: null, unread: 3 }); expect(j.unreadTotal).toBe(3);
  });
});

describe('the academy conversation on the staff page', () => {
  const open = async (showRead?: boolean) => {
    seen.at = undefined;
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ athleteId: 't1', name: 'T', channelId: 'c', mentorId: 'me', seat: 'coach', ...(showRead === undefined ? {} : { showRead }) })));
    await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><AcademyThreadPanel athleteId="t1" /></NextIntlClientProvider>); });
    await act(async () => {});
    return seen.at;
  };
  it('the answer that opens it: `showRead` for staff, by the setting of both', async () => {
    const answer = async () => (await OPEN(new Request('http://x/', { method: 'POST', body: JSON.stringify({ athleteId: 't1' }) }))).json() as Promise<Record<string, unknown>>;
    expect((await answer()).showRead).toBe(true);
    for (const who of ['me', 't1']) { s.prefs[who] = OFF; expect((await answer()).showRead).toBe(false); s.prefs[who] = null; }
    s.fail = true; expect((await answer()).showRead).toBe(false); s.fail = false;
    s.me = 't1'; expect(await answer()).not.toHaveProperty('showRead');
  });
  it('shows the trainee\'s read time only when the server says it may', async () => {
    expect(await open(true)).toBe('2026-12-21T09:00:00.000Z'); cleanup();
    expect(await open(false)).toBeNull(); cleanup();
    expect(await open()).toBeNull();
  });
});

describe('the run chat\'s ticks', () => {
  const readBy = [{ id: 'me' }, { id: 'a' }, { id: 'b' }];
  const got = (marks: string[]) => {
    s.message = { message: { id: 'm' }, readBy, deliveredTo: readBy };
    render(<ReadMarksContext.Provider value={marks}><RunChatMessageStatus /></ReadMarksContext.Provider>); cleanup();
    return s.statusGot;
  };
  it('everybody on: Stream\'s status gets exactly what it got', () => { expect(got(['me', 'a', 'b'])).toEqual(s.message); });
  it('without who turned it off; none at all when I did, or when nothing is known', () => {
    expect(got(['me', 'b'])).toMatchObject({ readBy: [{ id: 'me' }, { id: 'b' }], deliveredTo: [{ id: 'me' }, { id: 'b' }] });
    expect(got(['a', 'b'])).toMatchObject({ readBy: [{ id: 'me' }], deliveredTo: [{ id: 'me' }] });
    expect(got([])).toMatchObject({ readBy: [{ id: 'me' }] });
  });
});
