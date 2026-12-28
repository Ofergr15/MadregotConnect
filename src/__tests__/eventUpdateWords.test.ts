// MG-02: an edit of a live event that goes out with the notification on. Nothing is really sent: push is a stand-in.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { dev, newHarnessState } from './helpers/notifSenderHarness';

const h = vi.hoisted(() => ({} as ReturnType<typeof import('./helpers/notifSenderHarness').newHarnessState>));
let db: ReturnType<typeof createMemoryDb>;
let switchUnread = false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/push', async (orig) => (await import('./helpers/notifSenderHarness')).pushMock(await orig(), h));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => h.flag }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaff: async () => null }));
vi.mock('@/lib/cache/shared', async (orig) => ({ ...(await orig<object>()), invalidateShared: () => {} }));

const { POST } = await import('@/app/api/events/[id]/publish/route');

interface Push { title: string; body: string; url: string; tag: string; category: string }
const on = (enabled = true) => { db.tables.feature_enablements.push({ feature: 'event_update_true_words', scope_type: 'club', scope_id: '*', enabled }); };
const publish = async (body: object = { mode: 'now', notify: true }) => {
  h.calls = [];
  const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ id: 'e1' }) });
  const calls = h.calls as unknown[][];
  const pushes = calls.filter((c) => c[0] === 'sendPushLocalized');
  return { answer: await res.json(), calls, pushes, he: pushes[0]?.[2] as Push, en: pushes[0]?.[3] as Push };
};
const event = (row: object) => {
  db.tables.events.length = 0;
  db.tables.events.push({ id: 'e1', kind: 'race', name: 'מרוץ הלילה', date: '2099-03-05', status: 'published', publish_at: null, capacity: null, pending: null, version: 1, updated_at: null, ...row });
};
const EDITED = { pending: { fields: { date: '2099-03-12' } } };
const OLD = '🏆 מרוץ חדש!';

beforeEach(() => {
  Object.assign(h, newHarnessState());
  h.audience['all:'] = ['a1', 'b1-en'];
  switchUnread = false;
  db = createMemoryDb({
    schema: {
      events: ['id', 'kind', 'name', 'date', 'status', 'publish_at', 'capacity', 'pending', 'version', 'updated_at'],
      app_settings: ['key', 'value', 'updated_at'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
    },
    fail: (q) => (switchUnread && q.table === 'feature_enablements' ? { code: '57014', message: 'timeout' } : null),
  });
  event(EDITED);
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe.each([['the direct send', false], ['the one sender', true]])('%s', (_n, unified) => {
  beforeEach(() => { h.flag = unified; });

  it('on: says that it was updated, with the date as it is now, once to the same devices', async () => {
    const was = await publish();
    event(EDITED); on();
    const now = await publish();
    expect(now.answer).toMatchObject({ kind: 'update', notified: 2, event: { date: '2099-03-12', version: 2 } });
    expect(now.he).toMatchObject({ title: 'עדכון באירוע: מרוץ הלילה', body: 'הפרטים השתנו. התאריך: 12 במרץ. כל הפרטים באפליקציה.' });
    expect(now.en).toMatchObject({ title: 'Event updated: מרוץ הלילה', body: 'The details changed. The date: 12 Mar. All the details are in the app.' });
    expect(now.pushes).toHaveLength(1);
    expect(now.pushes[0][1]).toEqual([dev('a1'), dev('b1-en')]);
    // Nothing but the words differs.
    const rest = (p: Push) => ({ ...p, title: '', body: '' });
    expect([rest(now.he), rest(now.en)]).toEqual([rest(was.he), rest(was.en)]);
    expect(now.calls.map((c) => c[0])).toEqual(was.calls.map((c) => c[0]));
  });

  it.each([['no row', () => {}], ['a row that says off', () => on(false)], ['not read', () => { on(); switchUnread = true; }]])('off (%s): the words as before', async (_w, set) => {
    set();
    const { he, en, pushes } = await publish();
    expect(pushes).toHaveLength(1);
    expect(he).toMatchObject({ title: OLD, body: 'מרוץ הלילה · 12 במרץ', url: '/dashboard/calendar/e1', tag: 'event-e1-v2', category: 'events' });
    expect(en.body).toBe('מרוץ הלילה · 12 Mar');
  });

  it('on: an event that goes out for the first time is still new', async () => {
    on(); event({ status: 'draft' });
    const { answer, he } = await publish();
    expect(answer.kind).toBe('first');
    expect(he.title).toBe(OLD);
  });

  it('on: a scheduled event went live with no message, so its first edit is new and the next one is an update', async () => {
    on(); event({ ...EDITED, status: 'scheduled', publish_at: '2026-01-01T08:00:00Z' });
    const first = await publish();
    expect(first.answer).toMatchObject({ kind: 'update', event: { status: 'published', version: 2 } });
    expect(first.pushes).toHaveLength(1);
    expect(first.he).toMatchObject({ title: OLD, body: 'מרוץ הלילה · 12 במרץ' });
    db.tables.events[0].pending = { fields: { date: '2099-03-13' } };
    expect((await publish()).he.title).toBe('עדכון באירוע: מרוץ הלילה');
  });

  it.each([
    ['before anybody', () => { Object.defineProperty(h.audience, 'all:', { configurable: true, get: () => { throw new Error('people not read'); } }); }, 0],
    ['partway, after the push had started', () => { h.pushThrows = true; }, 1],
  ])('a send that threw %s: published, notifyFailed, and no number', async (_w, breakIt, started) => {
    breakIt();
    const { answer, pushes } = await publish();
    expect(pushes).toHaveLength(started);
    expect(answer).toMatchObject({ kind: 'update', event: { version: 2 }, notifyFailed: true });
    expect(answer).not.toHaveProperty('notified');
  });

  it.each([['nobody to send to', true], ['no message asked', false]])('%s: a real 0, and nothing failed', async (_w, notify) => {
    if (notify) h.audience['all:'] = []; else h.pushThrows = true;
    const { answer } = await publish({ mode: 'now', notify });
    expect(answer.notified).toBe(0);
    expect(answer).not.toHaveProperty('notifyFailed');
  });

  it('on: with the notification off, or nobody to send to, nothing is sent', async () => {
    on();
    expect((await publish({ mode: 'now' })).calls).toEqual([]);
    event(EDITED); h.audience['all:'] = [];
    expect((await publish()).pushes).toEqual([]);
  });
});
