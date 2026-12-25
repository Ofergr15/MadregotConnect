import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * PUT /api/notifications on a message that already went out. It used to match the row by id only: the
 * answer was "done" for a message nobody could take back, and a cancel turned `sent` into `cancelled`,
 * which removed it from every member's inbox (the inbox lists `status = 'sent'`).
 */
const db = createMemoryDb({
  schema: {
    scheduled_notifications: ['id', 'kind', 'title_he', 'body_he', 'title_en', 'body_en', 'url', 'image_url', 'audience_type', 'audience_id',
      'schedule_type', 'scheduled_at', 'recur_interval', 'recur_unit', 'next_run_at', 'last_sent_at', 'status', 'created_by', 'updated_at'],
  },
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/require-approver', () => ({ requireApprover: async () => ({ denied: null, email: 'staff@example.test' }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'staff' } }) }));
vi.mock('@/lib/push', () => ({ sendPushLocalized: async () => ({ sent: 0 }), resolveAudience: async () => [] }));
vi.mock('@/lib/feed/announce', () => ({ publishAnnouncement: async () => {} }));

const { PUT } = await import('@/app/api/notifications/route');
const put = (body: unknown) => PUT(new Request('http://x/api/notifications', { method: 'PUT', body: JSON.stringify(body) }));
const FUTURE = new Date(Date.now() + 3 * 86_400_000).toISOString();
const row = () => db.tables.scheduled_notifications[0];
const seed = (over: Record<string, unknown> = {}) => {
  db.tables.scheduled_notifications.length = 0;
  db.tables.scheduled_notifications.push({
    id: 'n1', kind: 'custom', title_he: 'כותרת', body_he: 'טקסט', title_en: null, body_en: null, url: '/dashboard', image_url: null,
    audience_type: 'all', audience_id: null, schedule_type: 'once_at', scheduled_at: FUTURE, recur_interval: null, recur_unit: null,
    next_run_at: FUTURE, last_sent_at: null, status: 'scheduled', created_by: 'staff@example.test', updated_at: null, ...over,
  });
};
beforeEach(() => seed());

const CHANGES: Array<[string, Record<string, unknown>]> = [
  ['a cancel', { status: 'cancelled' }],
  ['a new text', { title_he: 'אחר', body_he: 'אחר' }],
  ['a new time', { scheduled_at: FUTURE }],
  ['a new text and time (week setup)', { title_he: 'אחר', body_he: 'אחר', schedule_type: 'once_at', scheduled_at: FUTURE }],
  ['a new audience', { audience_type: 'academy', audience_id: null }],
  ['a new image', { image_url: 'https://example.test/a.png' }],
];

describe('a message that already went out', () => {
  it.each(CHANGES)('%s → 409 and the row stays exactly as it was', async (_n, change) => {
    for (const status of ['sent', 'silent']) {
      seed({ status, last_sent_at: '2026-12-20T08:00:00.000Z' });
      const before = { ...row() };
      const r = await put({ id: 'n1', ...change });
      expect(r.status).toBe(409);
      const j = await r.json();
      expect(j.code).toBe('not_waiting');
      expect(j.error).toMatch(/כבר נשלחה/);
      expect(row()).toEqual(before);
    }
  });

  it('the send that lands between the screen and the tap wins: 409, still sent', async () => {
    const real = db.client.from.bind(db.client);
    // The scanner claims the row while this request is being checked.
    const spy = vi.spyOn(db.client, 'from').mockImplementation(((t: string) => {
      const q = real(t);
      return new Proxy(q, { get: (o, k) => (k === 'update' ? (v: unknown) => { row().status = 'sent'; return o.update(v); } : Reflect.get(o, k)) });
    }) as never);
    const r = await put({ id: 'n1', status: 'cancelled' });
    spy.mockRestore();
    expect(r.status).toBe(409);
    expect(row().status).toBe('sent');
  });

  it('the retry for a database with no image column has the same condition', async () => {
    const real = db.client.from.bind(db.client);
    let first = true;
    const spy = vi.spyOn(db.client, 'from').mockImplementation(((t: string) => {
      const q = real(t);
      return new Proxy(q, {
        get: (o, k) => (k === 'update' && first
          ? (v: Record<string, unknown>) => { first = false; row().status = 'sent'; return o.update({ ...v, no_such_column: 1 }); }
          : Reflect.get(o, k)),
      });
    }) as never);
    const r = await put({ id: 'n1', title_he: 'אחר', image_url: 'https://example.test/a.png' });
    spy.mockRestore();
    expect(r.status).toBe(409);
    expect(row().title_he).toBe('כותרת');
  });
});

describe('what stays possible', () => {
  it.each(CHANGES)('%s of one that still waits → 200', async (_n, change) => {
    const r = await put({ id: 'n1', ...change });
    expect(r.status).toBe(200);
    expect((await r.json()).notification.id).toBe('n1');
  });

  it('a recurring message that already went out once still waits for its next run: editable, can be stopped', async () => {
    seed({ schedule_type: 'recurring', recur_interval: 1, recur_unit: 'week', last_sent_at: '2026-12-20T08:00:00.000Z' });
    expect((await put({ id: 'n1', title_he: 'אחר' })).status).toBe(200);
    expect((await put({ id: 'n1', status: 'cancelled' })).status).toBe(200);
    expect(row().status).toBe('cancelled');
  });

  it('a cancel sent twice (a lost answer, then again) answers with the cancelled row', async () => {
    expect((await put({ id: 'n1', status: 'cancelled' })).status).toBe(200);
    const again = await put({ id: 'n1', status: 'cancelled' });
    expect(again.status).toBe(200);
    expect((await again.json()).notification.status).toBe('cancelled');
  });

  it('an edit of a cancelled one → 409 that says so; a missing one → 404', async () => {
    seed({ status: 'cancelled' });
    const r = await put({ id: 'n1', title_he: 'אחר' });
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatch(/בוטלה/);
    expect((await put({ id: 'nope', title_he: 'אחר' })).status).toBe(404);
  });
});
