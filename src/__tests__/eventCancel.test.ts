// R6-07: an event is cancelled and stays, and whoever is registered or waiting is told once. Nothing is really sent: push is a mock.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const h = vi.hoisted(() => ({
  db: null as unknown as { client: any; tables: Record<string, any[]> },
  on: true, staff: true, sent: [] as Array<{ athleteId: string; title: string; body: string; url: string; kind: string }>,
  locales: new Map<string, string>(), fate: (_id: string): unknown => ({ status: 'fulfilled', value: { subscriptions: 1, delivered: 1 } }),
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db.client }));
vi.mock('@/lib/cache/shared', () => ({ SHARED_TAGS: { events: 'events' }, invalidateShared: vi.fn(), sharedCache: (f: unknown) => f }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async (f: string) => h.on && f === 'native_event_cancel' }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireStaffCaller: async () => ({ denied: h.staff ? null : new Response('{}', { status: 403 }), caller: { athleteId: 'coach', isStaff: true } }),
  requireStaff: async () => null,
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'm1', isStaff: false } }),
}));
vi.mock('@/lib/auth-session', () => ({ requireAthlete: async () => ({ ok: true, user: { athleteId: 'new', isStaff: false } }), requireSession: vi.fn(), authError: vi.fn() }));
vi.mock('@/lib/push', () => ({
  localesForAthletes: async () => h.locales,
  notifyAthletes: async (list: any[]) => list.map((o) => {
    h.sent.push({ athleteId: o.athleteId, kind: o.kind, url: o.url, ...o.copy(h.locales.get(o.athleteId) ?? 'he') });
    return h.fate(o.athleteId);
  }),
  resolveAudience: vi.fn(), subscriptionsForAthletes: vi.fn(),
}));
const route = await import('@/app/api/events/[id]/cancel/route');
const one = await import('@/app/api/events/[id]/route');
const list = await import('@/app/api/events/route');
const register = await import('@/app/api/events/[id]/register/route');
const publish = await import('@/app/api/events/[id]/publish/route');
const { nextEvents } = await import('@/lib/feed/my-week');

const ctx = { params: Promise.resolve({ id: 'e1' }) };
const get = async () => { const r = await route.GET(new Request('http://x'), ctx); return { status: r.status, body: await r.json() }; };
const post = async (seen?: unknown) => { const r = await route.POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ seen }) }), ctx); return { status: r.status, body: await r.json() }; };
const t = () => h.db.tables;
let fail: ((q: { op: string; table: string }) => boolean) | null;

beforeEach(() => {
  Object.assign(h, { on: true, staff: true, sent: [], locales: new Map(), fate: () => ({ status: 'fulfilled', value: { subscriptions: 1, delivered: 1 } }) });
  fail = null;
  h.db = createMemoryDb({
    schema: {
      events: ['id', 'kind', 'name', 'date', 'end_date', 'start_time', 'location', 'distances', 'capacity', 'registration_deadline', 'status', 'publish_at', 'pending', 'version', 'updated_at'],
      event_registrations: ['id', 'event_id', 'athlete_id', 'status', 'created_at'],
      event_blocks: ['id', 'event_id', 'kind', 'position', 'enabled', 'config'],
      athletes: ['id', 'status', 'is_youth', 'extra_roles', 'role', 'is_test_account'],
      app_settings: ['key', 'value', 'updated_at'],
    },
    unique: { app_settings: [['key']], event_registrations: [['event_id', 'athlete_id']] },
    fail: (q: any) => (fail?.(q) ? { code: '57014', message: 'timeout' } : null),
  }) as never;
  h.db.client.rpc = async () => ({ data: true, error: null });
  t().events.push({ id: 'e1', kind: 'social', name: 'ערב קהילה', date: '2099-03-05', end_date: null, status: 'published', capacity: 2, pending: null, version: 1 },
    { id: 'e2', kind: 'race', name: 'מרוץ', date: '2099-04-05', end_date: null, status: 'published', capacity: null, pending: null, version: 1 });
  const reg = (id: string, status: string, person: object = {}) => {
    t().event_registrations.push({ id: `r-${id}`, event_id: 'e1', athlete_id: id, status, created_at: '2026-12-01T00:00:00Z' });
    t().athletes.push({ id, status: 'active', is_youth: false, extra_roles: [], role: 'athlete', is_test_account: false, ...person });
  };
  reg('in', 'registered'); reg('waits', 'waitlisted'); reg('left', 'cancelled');
  reg('gone', 'registered', { status: 'inactive' }); reg('qa', 'registered', { is_test_account: true }); reg('young', 'registered', { is_youth: true });
  t().athletes.push({ id: 'nobody', status: 'active', role: 'athlete' });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('before the confirm', () => {
  it('says how many and the exact words, and sends and changes nothing', async () => {
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body).toMatchObject({ cancelled: null, people: 2, under21: 1, event: { id: 'e1' } });
    expect(body.texts).toEqual([{ locale: 'he', title: 'בוטל: ערב קהילה', body: expect.stringContaining('לא יתקיים'), people: 2 }]);
    expect(h.sent).toEqual([]);
    expect(t().app_settings).toEqual([]);
  });
  it('each language has its own words and its own number', async () => {
    h.locales.set('waits', 'en');
    expect((await get()).body.texts).toMatchObject([{ locale: 'he', people: 1 }, { locale: 'en', title: 'Cancelled: ערב קהילה', people: 1 }]);
  });
  it('more people than one read answers: every one is counted and told, each once', async () => {
    for (let i = 0; i < 1203; i++) {
      const id = `p${String(i).padStart(4, '0')}`;
      t().athletes.push({ id, status: 'active', role: 'athlete' });
      t().event_registrations.push({ id: `rp-${id}`, event_id: 'e1', athlete_id: id, status: 'registered' });
    }
    const { body } = await get();
    expect(body.people).toBe(1205);
    expect((await post(body.seen)).body.cancelled).toMatchObject({ people: 1205, notTold: 0 });
    expect(new Set(h.sent.map((s) => s.athleteId)).size).toBe(1205);
    expect(h.sent).toHaveLength(1205);
  });
  it('who is under 21, or who is registered, was not read: no number at all', async () => {
    for (const table of ['athletes', 'event_registrations']) {
      fail = (q) => q.table === table;
      expect((await get()).status, table).toBe(500);
    }
  });
});

describe('the cancel', () => {
  it('goes to registered and waiting alone, in the words that were shown, and everything stays', async () => {
    const before = structuredClone([t().events, t().event_registrations]);
    const { body: shown } = await get();
    const { status, body } = await post(shown.seen);
    expect(status).toBe(200);
    expect(body.cancelled).toEqual({ at: expect.any(String), people: 2, notTold: 0 });
    expect(h.sent.map((s) => s.athleteId).sort()).toEqual(['in', 'waits']);
    expect(h.sent[0]).toMatchObject({ title: shown.texts[0].title, body: shown.texts[0].body, kind: 'event_cancelled', url: '/dashboard/calendar/e1' });
    expect([t().events, t().event_registrations]).toEqual(before);
  });
  it('again, or two at once: one message to each', async () => {
    const { seen } = (await get()).body;
    const both = await Promise.all([post(seen), post(seen)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect((await post('whatever')).body.cancelled).toMatchObject({ people: 2, notTold: 0 });
    expect((await get()).body).toEqual({ event: expect.anything(), cancelled: { at: expect.any(String), people: 2, notTold: 0 } });
    expect(h.sent).toHaveLength(2);
  });
  it('somebody registered since, or the name was changed: asked again, nothing is sent', async () => {
    const { seen } = (await get()).body;
    t().athletes.push({ id: 'late', status: 'active', role: 'athlete' });
    t().event_registrations.push({ id: 'r-late', event_id: 'e1', athlete_id: 'late', status: 'registered' });
    const r = await post(seen);
    expect(r).toMatchObject({ status: 409, body: { code: 'changed', people: 3 } });
    t().events[0].name = 'ערב אחר';
    expect((await post(r.body.seen)).body).toMatchObject({ code: 'changed', texts: [{ title: 'בוטל: ערב אחר' }] });
    expect((await post()).status).toBe(400);
    expect(h.sent).toEqual([]);
    expect(t().app_settings).toEqual([]);
  });
  it('the mark could not be written: nobody is told', async () => {
    const { seen } = (await get()).body;
    fail = (q) => q.table === 'app_settings' && q.op === 'insert';
    expect((await post(seen)).status).toBe(500);
    expect(h.sent).toEqual([]);
  });
  it('somebody it did not reach is counted; nobody registered: cancelled with no message', async () => {
    h.fate = (id) => (id === 'in' ? { status: 'rejected', reason: 'x' } : { status: 'fulfilled', value: { subscriptions: 0, delivered: 0, lost: true } });
    expect((await post((await get()).body.seen)).body.cancelled).toMatchObject({ people: 2, notTold: 2 });
    t().app_settings.length = 0; t().event_registrations.length = 0; h.sent.length = 0;
    const p = (await get()).body;
    expect(p).toMatchObject({ people: 0, under21: 0, texts: [] });
    expect((await post(p.seen)).body.cancelled).toMatchObject({ people: 0, notTold: 0 });
    expect(h.sent).toEqual([]);
  });
  it('one that is over, or was not published yet, is refused', async () => {
    t().events[0].date = '2020-01-01';
    expect(await get()).toMatchObject({ status: 409, body: { code: 'event_over' } });
    Object.assign(t().events[0], { date: '2099-03-05', status: 'draft' });
    expect(await post('x')).toMatchObject({ status: 409, body: { code: 'not_published' } });
  });
  it('off, or not staff: nothing', async () => {
    const { seen } = (await get()).body;
    h.on = false;
    expect([(await get()).status, (await post(seen)).status]).toEqual([404, 404]);
    Object.assign(h, { on: true, staff: false });
    expect([(await get()).status, (await post(seen)).status]).toEqual([403, 403]);
    expect(t().app_settings).toEqual([]);
  });
});

describe('an event that was cancelled', () => {
  const mark = () => t().app_settings.push({ key: 'event_cancelled:e1', value: JSON.stringify({ at: '2026-12-25T10:00:00Z', by: 'coach', people: 2, notTold: 0 }) });
  it('stays in the calendar and on its page, marked, also when the switch is off again', async () => {
    const page = async () => (await (await one.GET(new Request('http://x'), ctx)).json()).event;
    const all = async () => (await (await list.GET(new Request('http://x/api/events?from=2099-01-01'))).json()).events;
    expect(await page()).not.toHaveProperty('cancelled');
    mark(); h.on = false;
    expect(await page()).toMatchObject({ id: 'e1', cancelled: true, cancelled_at: '2026-12-25T10:00:00Z' });
    const events = await all();
    expect(events.map((e: any) => [e.id, e.cancelled])).toEqual([['e1', true], ['e2', undefined]]);
    expect(JSON.stringify(events)).not.toContain('coach');
    fail = (q) => q.table === 'app_settings';
    expect(await all()).toHaveLength(2);
    expect((await page()).id).toBe('e1');
  });
  it('is no race to train for', async () => {
    const { loadClubRaces } = await import('@/lib/academy/goal-server');
    t().events.forEach((e) => { e.kind = 'race'; });
    expect((await loadClubRaces(h.db.client, '2099-01-01')).map((r) => r.eventId)).toEqual(['e1', 'e2']);
    mark();
    expect((await loadClubRaces(h.db.client, '2099-01-01')).map((r) => r.eventId)).toEqual(['e2']);
  });
  it('nobody new registers, and whoever is in stays in', async () => {
    mark();
    const r = await register.POST(new Request('http://x', { method: 'POST' }), ctx);
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ code: 'event_cancelled' });
    expect(t().event_registrations).toHaveLength(6);
    expect(t().event_registrations.find((x) => x.athlete_id === 'waits').status).toBe('waitlisted');
  });
  it('is not what comes next, and no "new event" goes out about it', async () => {
    expect((await nextEvents(h.db.client, '2099-01-01', false))?.map((e) => e.id)).toEqual(['e1', 'e2']);
    mark();
    expect((await nextEvents(h.db.client, '2099-01-01', false))?.map((e) => e.id)).toEqual(['e2']);
    t().events[0].pending = { fields: { name: 'x' } };
    const r = await publish.POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ mode: 'now', notify: true }) }), ctx);
    expect(r.status).toBe(409);
    expect(t().events[0].name).toBe('ערב קהילה');
  });
});
