// Staff bug 28: publishing an event timed out, the coach pressed again, and the club got two events and two pushes.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const COLS = ['id', 'kind', 'name', 'date', 'location', 'description', 'end_date', 'start_time', 'lat', 'lng', 'waze_url', 'distances', 'race_class', 'website', 'agenda', 'gear', 'faqs', 'capacity', 'registration_deadline', 'created_by', 'status', 'cover_image_url', 'logo_url'];
let n = 0;
const db = createMemoryDb({ schema: { events: COLS }, unique: { events: [['id']] }, defaults: { events: () => ({ id: `generated-${++n}` }) } });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
let athleteId = 'coach-1';
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({ ok: true, user: { isStaff: true, isSuperUser: false, athleteId } }),
  authError: () => new Response('{}', { status: 401 }),
}));
const push = vi.hoisted(() => vi.fn(async () => ({ sent: 1 })));
vi.mock('@/lib/push', () => ({ resolveAudience: async () => [{ endpoint: 's' }], sendPushLocalized: push }));

const BASE = { kind: 'race', name: 'Synthetic', date: '2027-01-06', location: 'Test' };
const post = async (b: object) => {
  const { POST } = await import('@/app/api/events/route');
  const res = await POST(new Request('http://x/api/events', { method: 'POST', body: JSON.stringify({ ...BASE, ...b }) }));
  return { status: res.status, body: await res.json() };
};
const KEY = '3F2504E0-4F89-11D3-9A0C-0305E82C3301';

beforeEach(() => { db.tables.events.length = 0; push.mockClear(); athleteId = 'coach-1'; });

describe('POST /api/events with a clientKey', () => {
  it('the same key twice: one event, one push, the first event in the answer', async () => {
    const a = await post({ clientKey: KEY });
    const b = await post({ clientKey: KEY });
    expect(a).toMatchObject({ status: 200, body: { notified: true } });
    expect(a.body).not.toHaveProperty('duplicate');
    expect(a.body.event.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(b).toMatchObject({ status: 200, body: { duplicate: true, notified: false, event: { id: a.body.event.id } } });
    expect(db.tables.events).toHaveLength(1);
    expect(push).toHaveBeenCalledTimes(1);
  });
  it('two at once are one too', async () => {
    const r = await Promise.all([post({ clientKey: KEY }), post({ clientKey: KEY })]);
    expect(r.map((x) => x.status)).toEqual([200, 200]);
    expect(db.tables.events).toHaveLength(1);
    expect(push).toHaveBeenCalledTimes(1);
  });
  it('another key, or the same key from another person, is another event', async () => {
    await post({ clientKey: KEY });
    await post({ clientKey: `${KEY}-2` });
    athleteId = 'coach-2';
    expect((await post({ clientKey: KEY })).body).not.toHaveProperty('duplicate');
    expect(db.tables.events).toHaveLength(3);
  });
  it('without a key (every shipped app): as before, two events', async () => {
    await post({}); await post({});
    expect(db.tables.events).toHaveLength(2);
    expect(push).toHaveBeenCalledTimes(2);
  });
  it.each(['short', 'has spaces in it', 12345678, 'x'.repeat(129)])('a malformed key is 400 and writes nothing: %s', async (clientKey) => {
    expect((await post({ clientKey })).status).toBe(400);
    expect(db.tables.events).toHaveLength(0);
  });
});
