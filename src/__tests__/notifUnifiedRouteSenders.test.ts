import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dev, fakeDb, newHarnessState, offThenOn } from './helpers/notifSenderHarness';

/**
 * notif_unified_senders (d0112), the request-driven senders: the move check, the Settings test push, the
 * Notification Center composer ("send now"), staff publish › message, a new event, an event publish, a club
 * post. Per sender, run through the real route handler: flag OFF → the pre-d0112 transport calls (written out
 * here from that code); flag ON → one sendNotification call; and ON's transport calls equal OFF's.
 */

const h = vi.hoisted(() => ({} as ReturnType<typeof import('./helpers/notifSenderHarness').newHarnessState>));
vi.mock('@/lib/push', async (orig) => (await import('./helpers/notifSenderHarness')).pushMock(await orig(), h));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => h.flag }));
vi.mock('@/lib/notifications/send', async (orig) => {
  const m = await orig<typeof import('@/lib/notifications/send')>();
  return { ...m, sendNotification: vi.fn(m.sendNotification) };
});
vi.mock('@/lib/supabase/server', async () => ({ createServerClient: () => (globalThis as { __db?: unknown }).__db }));

const user = { athleteId: 'me', email: 'coach@x', name: 'Coach', groupId: 'g1', isStaff: true, isSuperUser: true, canApprove: true };
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<object>()),
  requireSession: async () => ({ ok: true, user }),
  requireAthlete: async () => ({ ok: true, user }),
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  requireCallerForAthlete: async () => ({ denied: null }),
  requireStaff: async () => null,
}));
vi.mock('@/lib/auth/require-approver', () => ({ requireApprover: async () => ({ denied: null, email: 'coach@x' }) }));
vi.mock('@/lib/feed/announce', () => ({ publishAnnouncement: async () => {} }));
vi.mock('@/lib/feed/notify', () => ({ notifyMentions: async () => {} }));
// Who may see the post is its own rule (feedNewPostPushGate.test.ts); here everyone may.
vi.mock('@/lib/feed/author-gate', () => ({ recipientsWhoMaySee: async (_db: unknown, _item: string, ids: string[]) => ids }));
vi.mock('@/lib/week-setup/server', async (orig) => ({ ...(await orig<object>()), logWeek: async () => {} }));
vi.mock('@/lib/events/server', async (orig) => ({ ...(await orig<object>()), replaceBlocks: async () => {} }));
vi.mock('@/lib/events/rsvp-server', () => ({ rebalanceWaitlist: async () => {} }));
vi.mock('@/lib/cache/shared', async (orig) => ({ ...(await orig<object>()), invalidateShared: () => {} }));

import { sendNotification } from '@/lib/notifications/send';

const sn = vi.mocked(sendNotification);
const setDb = (fixtures: Record<string, unknown>) => { (globalThis as { __db?: unknown }).__db = fakeDb(fixtures); };
const post = (body: unknown) => new Request('http://localhost/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

beforeEach(() => {
  Object.assign(h, newHarnessState());
  sn.mockClear();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

async function run(scenario: () => Promise<unknown>, fixtures: Record<string, unknown> = {}) {
  const { off, on } = await offThenOn(h, async () => {
    setDb(fixtures);
    const before = sn.mock.calls.length;
    await scenario();
    if (!h.flag) expect(sn.mock.calls.length, 'flag off must not call sendNotification').toBe(before);
  });
  expect(sn).toHaveBeenCalledTimes(1);
  return { off, on, call: sn.mock.calls[0] };
}

describe('admin/move test-push', () => {
  it("OFF: sendPushDetailed(own devices, the fixed check payload); ON: transport 'single', equal", async () => {
    const { POST } = await import('@/app/api/admin/move/route');
    const { off, on, call } = await run(() => POST(post({ action: 'test-push' })), { push_subscriptions: [dev('me')] });
    expect(off).toHaveLength(1);
    expect(off[0]).toEqual(['sendPushDetailed', [dev('me')], expect.objectContaining({ title: 'בדיקת מעבר', url: '/dashboard/move', tag: 'move-check' })]);
    expect(Object.keys((off[0] as unknown[])[2] as object).sort()).toEqual(['body', 'tag', 'title', 'url']);
    expect(call).toEqual(['move_check', { devices: [dev('me')] }, expect.objectContaining({ transport: 'single' })]);
    expect(on).toEqual(off);
  });
});

describe('push/test', () => {
  it('OFF: no category, badge 0, a fresh tag; ON: equal (same clock)', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] });
    vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
    try {
      const { POST } = await import('@/app/api/push/test/route');
      const scenario = async () => { vi.setSystemTime(new Date('2026-12-01T10:00:00Z')); const p = POST(post({ athleteId: 'me' })); await vi.runAllTimersAsync(); return p; };
      const { off, on, call } = await run(scenario, { push_subscriptions: [] });
      expect(off[1]).toEqual(['sendPushLocalized', [dev('me')],
        expect.objectContaining({ url: '/dashboard/notifications', tag: `push-test-${Date.parse('2026-12-01T10:00:00Z')}`, badge: 0 }),
        expect.objectContaining({ badge: 0 })]);
      expect((off[1] as unknown[])[2]).not.toHaveProperty('category');
      expect(call?.slice(0, 2)).toEqual(['push_test', { devices: [dev('me')] }]);
      expect(on).toEqual(off);
    } finally { vi.useRealTimers(); }
  });
});

describe('notifications composer (send now)', () => {
  it("OFF: resolveAudience(row's audience) + the news push with notif-<id>; ON: { audience } via sendNotification, equal", async () => {
    h.audience['group:g7'] = ['a1', 'b1'];
    const { POST } = await import('@/app/api/notifications/route');
    const body = { title_he: 'כותרת', body_he: 'גוף', title_en: 'Title', body_en: 'Body', schedule_type: 'now', audience_type: 'group', audience_id: 'g7', url: '/feed' };
    const { off, on, call } = await run(() => POST(post(body)));
    expect(off[0]).toEqual(['resolveAudience', 'group', 'g7']);
    expect(off[1]).toEqual(['sendPushLocalized', [dev('a1'), dev('b1')],
      { title: 'כותרת', body: 'גוף', url: '/feed', tag: 'notif-scheduled_notifications-1', category: 'news' },
      { title: 'Title', body: 'Body', url: '/feed', tag: 'notif-scheduled_notifications-1', category: 'news' }]);
    expect(off).toHaveLength(2);
    expect(call?.slice(0, 2)).toEqual(['custom', { audience: 'group', id: 'g7' }]);
    expect(on).toEqual(off);
  });
});

describe('admin/publish/message', () => {
  it('OFF: one news push per audience row, image as icon + image; ON: equal', async () => {
    h.audience['all:'] = ['a1'];
    const { POST } = await import('@/app/api/admin/publish/message/route');
    const { off, on, call } = await run(() => POST(post({ text: 'שלום לכולם', audience: { mode: 'all' }, push: true, imageUrl: 'https://img/x.png' })));
    expect(off[0]).toEqual(['resolveAudience', 'all', null]);
    const he = (off[1] as unknown[])[2];
    expect(he).toMatchObject({ url: '/feed', tag: expect.stringMatching(/^notif-[0-9a-f-]{36}$/), category: 'news', icon: 'https://img/x.png', image: 'https://img/x.png' });
    expect(call?.slice(0, 2)).toEqual(['custom', { audience: 'all', id: null }]);
    // Each send has a row id of its own (lib/publish/earlier-try), so the tags differ and nothing else does.
    const noTag = (x: unknown) => JSON.parse(JSON.stringify(x).replace(/notif-[0-9a-f-]{36}/g, 'notif-ID'));
    expect(noTag(on)).toEqual(noTag(off));
  });
});

describe('events: create + publish', () => {
  const ev = { kind: 'race', name: 'מרוץ', date: '2026-12-20', location: 'TLV' };

  it('POST /api/events — OFF: the club, events push, event-<id> tag; ON: { audience: all } with skipEmptyPush, equal', async () => {
    h.audience['all:'] = ['a1', 'b1-en'];
    const { POST } = await import('@/app/api/events/route');
    const { off, on, call } = await run(() => POST(post(ev)));
    expect(off[0]).toEqual(['resolveAudience', 'all', null]);
    expect(off[1]).toEqual(['sendPushLocalized', [dev('a1'), dev('b1-en')], expect.objectContaining({ url: '/dashboard/calendar/events-1', tag: 'event-events-1', category: 'events' }), expect.any(Object)]);
    expect(call).toEqual(['event_new', { audience: 'all', id: null }, expect.objectContaining({ skipEmptyPush: true })]);
    expect(on).toEqual(off);
  });

  it('POST /api/events with nobody to push to — neither path calls the push transport', async () => {
    const { POST } = await import('@/app/api/events/route');
    const { off, on } = await run(() => POST(post(ev)));
    expect(off).toEqual([['resolveAudience', 'all', null]]);
    expect(on).toEqual(off);
  });

  it('POST /api/events/[id]/publish notify — OFF: event-<id>-v<version>; ON: equal', async () => {
    h.audience['all:'] = ['a1'];
    const { POST } = await import('@/app/api/events/[id]/publish/route');
    const row = { id: 'e9', status: 'draft', kind: 'race', name: 'מרוץ', date: '2026-12-20', version: 3 };
    const { off, on, call } = await run(() => POST(post({ mode: 'now', notify: true }), { params: Promise.resolve({ id: 'e9' }) }), { events: [row] });
    expect(off[1]).toEqual(['sendPushLocalized', [dev('a1')], expect.objectContaining({ url: '/dashboard/calendar/e9', tag: expect.stringMatching(/^event-e9-v\d+$/), category: 'events' }), expect.any(Object)]);
    expect(call?.[0]).toBe('event_new');
    expect(on).toEqual(off);
  });
});

describe('feed/posts', () => {
  it("OFF: the author's group minus the author, teammates category; ON: those devices via sendNotification, equal", async () => {
    h.audience['group:g1'] = ['me', 'a1'];
    const { POST } = await import('@/app/api/feed/posts/route');
    const created = { id: 'f1', type: 'post', athlete_id: 'me', payload: {}, occurred_at: '2026-12-01T10:00:00Z' };
    const { off, on, call } = await run(() => POST(post({ body: 'ריצה טובה' })), { feed_items: [created] });
    expect(off[0]).toEqual(['resolveAudience', 'group', 'g1']);
    expect(off[1]).toEqual(['sendPushLocalized', [dev('a1')], expect.objectContaining({ tag: expect.stringMatching(/^feed-post-/), category: 'teammates' }), expect.any(Object)]);
    expect(call?.slice(0, 2)).toEqual(['feed_post', { devices: [dev('a1')] }]);
    expect(on).toEqual(off);
  });
});
