import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Q-167 part 1: paging on GET /api/academy/hub (trainees, by name) and on
 * GET /api/academy/threads/messages (older than a message id). The real gates run;
 * only the session, the DB, the hub reader and Stream are faked. A call with no paging
 * param must answer exactly what it did before.
 */
let user: any = null;
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => (user ? { ok: true, user } : { ok: false, status: 401, error: 'no session' }),
  authError: () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));

const roster = [
  { athleteId: 'a3', name: 'גלית' }, { athleteId: 'a1', name: 'אבי' }, { athleteId: 'a5', name: 'דנה' },
  { athleteId: 'a2', name: 'בני' }, { athleteId: 'a4', name: 'דנה' },
];
const hubPayload = (o: any) => ({ view: o.view, views: o.views, trainees: roster.map((t) => ({ ...t })), counts: { total: roster.length } });
const readHub = vi.fn(async (o: any) => hubPayload(o));
vi.mock('@/lib/academy/hub-server', () => ({ readHub: (o: any) => readHub(o) }));
vi.mock('@/lib/academy/trainee-coaches', () => ({
  coachIdsByTrainee: async () => new Map(),
  traineeIdsOfCoach: async () => ['t1'],
  coachIdsOf: async (_s: any, id: string) => (id === 't1' ? ['c1'] : []),
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => {
      const q: any = {
        select: () => q, eq: () => q, in: () => q,
        maybeSingle: async () => ({ data: { id: 't1', name: 'T One', is_academy: true, academy_coach_id: 'c1' }, error: null }),
      };
      return q;
    },
  }),
}));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => undefined }));
vi.mock('@/lib/academy/thread-server', () => ({ academyManagerAthleteIds: async () => [] }));

// 120 messages m000 (oldest) … m119 (newest), one minute apart.
const all = Array.from({ length: 120 }, (_, i) => ({
  id: `m${String(i).padStart(3, '0')}`, text: `hi ${i}`, user: { id: i % 2 ? 'c1' : 't1', name: 'x' },
  created_at: new Date(Date.UTC(2026, 11, 1, 8, i)).toISOString(),
}));
// `exists` false = a thread nobody has opened: queryChannels finds nothing.
let exists = true;
let msgs = all;
const channelQuery = vi.fn(async (o: any) => {
  const end = msgs.findIndex((m) => m.id === o.messages.id_lt);
  const older = end < 0 ? [] : msgs.slice(0, end);
  return { messages: older.slice(-o.messages.limit) };
});
const queryChannels = vi.fn(async (_f: any, _s: any, o: any) =>
  (exists ? [{ state: { messages: o.message_limit ? msgs.slice(-o.message_limit) : [] }, query: channelQuery }] : []));
// `client.channel(...)` would be get-or-create on query: the reader must never reach for it.
const clientChannel = vi.fn(() => ({ query: channelQuery, create: vi.fn(), watch: vi.fn() }));
vi.mock('@/lib/stream/server', () => ({
  CHANNEL_TYPE: 'messaging',
  getStreamServerClient: () => ({ queryChannels, channel: clientChannel }),
}));
/** Every request this test's fake Stream saw. */
const streamCalls = () => queryChannels.mock.calls.length + channelQuery.mock.calls.length;

const trainee = { email: 't@x', isSuperUser: false, canApprove: false, isStaff: false, athleteId: 't1', role: 'runner', isCoreRunner: false };
const other = { ...trainee, athleteId: 't2' };
const coach = { ...trainee, athleteId: 'c1', role: 'academy_coach', isStaff: true };
const strangerCoach = { ...coach, athleteId: 'c2' };
const manager = { ...coach, athleteId: 'm1', roles: ['academy_coach', 'academy_manager'] };

const req = (url: string) => new Request(`http://x${url}`, { headers: { authorization: 'Bearer t' } });
const hub = await import('@/app/api/academy/hub/route');
const thread = await import('@/app/api/academy/threads/messages/route');

beforeEach(() => {
  user = null; exists = true; msgs = all;
  readHub.mockClear(); queryChannels.mockClear(); channelQuery.mockClear(); clientChannel.mockClear();
});

describe('GET /api/academy/hub paging', () => {
  it('unauthenticated is refused, paging or not', async () => {
    expect((await hub.GET(req('/api/academy/hub?limit=2'))).status).toBe(401);
  });
  it('no params: the payload exactly as readHub built it (order kept, no page)', async () => {
    user = manager;
    const body = await (await hub.GET(req('/api/academy/hub'))).json();
    expect(body).toEqual(hubPayload({ view: 'manager', views: body.views }));
    expect(body.page).toBeUndefined();
  });
  it('first page, next page, end — by name then id; counts stay whole-scope', async () => {
    user = manager;
    const p1 = await (await hub.GET(req('/api/academy/hub?limit=2'))).json();
    expect(p1.trainees.map((t: any) => t.athleteId)).toEqual(['a1', 'a2']);
    expect(p1.counts).toEqual({ total: 5 });
    expect(p1.page).toMatchObject({ limit: 2, total: 5 });
    expect(p1.page.nextCursor).toEqual(expect.any(String));
    const p2 = await (await hub.GET(req(`/api/academy/hub?limit=2&cursor=${p1.page.nextCursor}`))).json();
    expect(p2.trainees.map((t: any) => t.athleteId)).toEqual(['a3', 'a4']);
    const p3 = await (await hub.GET(req(`/api/academy/hub?limit=2&cursor=${p2.page.nextCursor}`))).json();
    // The two "דנה" straddle the page edge: the id breaks the tie, so a5 is neither lost nor repeated.
    expect(p3.trainees.map((t: any) => t.athleteId)).toEqual(['a5']);
    expect(p3.page.nextCursor).toBeNull();
  });
  it('paging never widens: a coach still gets their own scope from readHub', async () => {
    user = coach;
    const body = await (await hub.GET(req('/api/academy/hub?view=manager&limit=1'))).json();
    expect(body.view).toBe('coach');
    expect([...readHub.mock.calls[0][0].scope]).toEqual(['t1']);
  });
  it('nextCursor from the one read: exactly limit left is the end, limit+1 is not', async () => {
    user = manager;
    const all5 = await (await hub.GET(req('/api/academy/hub?limit=5'))).json();
    expect(all5.trainees).toHaveLength(5);
    expect(all5.page.nextCursor).toBeNull();
    const four = await (await hub.GET(req('/api/academy/hub?limit=4'))).json();
    expect(four.trainees).toHaveLength(4);
    expect(four.page.nextCursor).toEqual(expect.any(String));
    const last = await (await hub.GET(req(`/api/academy/hub?limit=4&cursor=${four.page.nextCursor}`))).json();
    expect(last.trainees.map((t: any) => t.athleteId)).toEqual(['a5']);
    expect(last.page.nextCursor).toBeNull();
    expect(readHub).toHaveBeenCalledTimes(3);
  });
  it('bad limit or cursor is a 400', async () => {
    user = manager;
    expect((await hub.GET(req('/api/academy/hub?limit=0'))).status).toBe(400);
    expect((await hub.GET(req('/api/academy/hub?limit=abc'))).status).toBe(400);
    expect((await hub.GET(req('/api/academy/hub?cursor=%%%'))).status).toBe(400);
  });
});

describe('GET /api/academy/threads/messages paging', () => {
  it('unauthenticated is refused', async () => {
    expect((await thread.GET(req('/api/academy/threads/messages?athleteId=t1&limit=10'))).status).toBe(401);
  });
  it('self allowed; another member and an unpaired coach refused; paired coach and manager allowed', async () => {
    user = trainee; expect((await thread.GET(req('/api/academy/threads/messages?athleteId=t1&limit=10'))).status).toBe(200);
    user = other; expect((await thread.GET(req('/api/academy/threads/messages?athleteId=t1&limit=10'))).status).toBe(403);
    user = strangerCoach; expect((await thread.GET(req('/api/academy/threads/messages?athleteId=t1&before=m050'))).status).toBe(403);
    user = coach; expect((await thread.GET(req('/api/academy/threads/messages?athleteId=t1&limit=10'))).status).toBe(200);
    user = manager; expect((await thread.GET(req('/api/academy/threads/messages?athleteId=t1&limit=10'))).status).toBe(200);
    expect(channelQuery).not.toHaveBeenCalled();
  });
  it('no params: the newest 100, no page field, same keys as before', async () => {
    user = trainee;
    const body = await (await thread.GET(req('/api/academy/threads/messages?athleteId=t1'))).json();
    expect(queryChannels.mock.calls[0][2].message_limit).toBe(100);
    expect(body.messages).toHaveLength(100);
    expect(Object.keys(body).sort()).toEqual(['athleteId', 'mentorIds', 'messages', 'name', 'seat', 'viewerId']);
  });
  it('first page, next page, end', async () => {
    user = trainee;
    const p1 = await (await thread.GET(req('/api/academy/threads/messages?athleteId=t1&limit=50'))).json();
    expect(p1.messages.map((m: any) => m.id)[0]).toBe('m070');
    expect(p1.page).toEqual({ limit: 50, hasMore: true, nextBefore: 'm070' });
    const p2 = await (await thread.GET(req(`/api/academy/threads/messages?athleteId=t1&limit=50&before=${p1.page.nextBefore}`))).json();
    expect(channelQuery.mock.calls[0][0]).toMatchObject({ messages: { limit: 51, id_lt: 'm070' }, watch: false, presence: false });
    expect(p2.messages.map((m: any) => m.id)[0]).toBe('m020');
    expect(p2.page).toEqual({ limit: 50, hasMore: true, nextBefore: 'm020' });
    const p3 = await (await thread.GET(req(`/api/academy/threads/messages?athleteId=t1&before=${p2.page.nextBefore}`))).json();
    expect(p3.messages).toHaveLength(20);
    expect(p3.page).toEqual({ limit: 50, hasMore: false, nextBefore: null });
  });
  it('limit is capped at 100; a malformed before is a 400', async () => {
    user = trainee;
    const capped = await (await thread.GET(req('/api/academy/threads/messages?athleteId=t1&limit=500'))).json();
    expect(queryChannels.mock.calls[0][2].message_limit).toBe(101);
    expect(capped.messages).toHaveLength(100);
    expect(capped.page).toEqual({ limit: 100, hasMore: true, nextBefore: 'm020' });
    expect((await thread.GET(req('/api/academy/threads/messages?athleteId=t1&before=a%20b'))).status).toBe(400);
    expect((await thread.GET(req('/api/academy/threads/messages?athleteId=t1&limit=-1'))).status).toBe(400);
  });
  it('a thread that does not exist: empty page, nothing created, client.channel never used', async () => {
    user = trainee; exists = false;
    const before = await (await thread.GET(req('/api/academy/threads/messages?athleteId=t1&before=m050'))).json();
    expect(before.messages).toEqual([]);
    expect(before.page).toEqual({ limit: 50, hasMore: false, nextBefore: null });
    expect(before.degraded).toBeUndefined();
    const first = await (await thread.GET(req('/api/academy/threads/messages?athleteId=t1&limit=10'))).json();
    expect(first.messages).toEqual([]);
    expect(first.page).toEqual({ limit: 10, hasMore: false, nextBefore: null });
    const bare = await (await thread.GET(req('/api/academy/threads/messages?athleteId=t1'))).json();
    expect(bare.messages).toEqual([]);
    expect(bare.page).toBeUndefined();
    expect(clientChannel).not.toHaveBeenCalled();
    expect(channelQuery).not.toHaveBeenCalled();
    expect(queryChannels).toHaveBeenCalledTimes(3);
    for (const c of queryChannels.mock.calls) {
      expect(c[0]).toEqual({ type: 'messaging', id: expect.any(String) });
      expect(c[2]).toMatchObject({ watch: false, state: true });
    }
  });
  it('the before path pages the channel queryChannels found, never client.channel', async () => {
    user = trainee;
    await thread.GET(req('/api/academy/threads/messages?athleteId=t1&limit=5&before=m050'));
    expect(clientChannel).not.toHaveBeenCalled();
    expect(queryChannels.mock.calls[0][2].message_limit).toBe(0);
    expect(channelQuery).toHaveBeenCalledTimes(1);
  });
  describe('hasMore at the exact boundary, one message read per page', () => {
    const only = (n: number) => all.slice(0, n);
    it('first page: exactly limit messages is the whole thread', async () => {
      user = trainee; msgs = only(10);
      const b = await (await thread.GET(req('/api/academy/threads/messages?athleteId=t1&limit=10'))).json();
      expect(b.messages).toHaveLength(10);
      expect(b.page).toEqual({ limit: 10, hasMore: false, nextBefore: null });
      expect(streamCalls()).toBe(1);
    });
    it('first page: limit + 1 messages has more, the oldest one dropped', async () => {
      user = trainee; msgs = only(11);
      const b = await (await thread.GET(req('/api/academy/threads/messages?athleteId=t1&limit=10'))).json();
      expect(b.messages.map((m: any) => m.id)).toEqual(only(11).slice(1).map((m) => m.id));
      expect(b.page).toEqual({ limit: 10, hasMore: true, nextBefore: 'm001' });
      expect(streamCalls()).toBe(1);
    });
    it('older page: exactly limit older than `before` is the end', async () => {
      user = trainee; msgs = only(20);
      const b = await (await thread.GET(req('/api/academy/threads/messages?athleteId=t1&limit=10&before=m010'))).json();
      expect(b.messages.map((m: any) => m.id)).toEqual(only(10).map((m) => m.id));
      expect(b.page).toEqual({ limit: 10, hasMore: false, nextBefore: null });
      expect(channelQuery).toHaveBeenCalledTimes(1);
    });
    it('older page: limit + 1 older than `before` has more', async () => {
      user = trainee; msgs = only(20);
      const b = await (await thread.GET(req('/api/academy/threads/messages?athleteId=t1&limit=10&before=m011'))).json();
      expect(b.messages.map((m: any) => m.id)).toEqual(only(11).slice(1).map((m) => m.id));
      expect(b.page).toEqual({ limit: 10, hasMore: true, nextBefore: 'm001' });
      expect(channelQuery).toHaveBeenCalledTimes(1);
    });
  });
});
