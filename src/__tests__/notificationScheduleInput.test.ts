// /api/notifications: a schedule time that is not a time was a 500 (`toISOString()` throws
// on an Invalid Date), and a PUT carrying only one of the two schedule fields recomputed
// next_run_at from the body alone — a new time alone → null (the cron never sends it),
// schedule_type alone → now (sent at the next scan).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const db = createMemoryDb({
  schema: {
    scheduled_notifications: ['id', 'kind', 'title_he', 'body_he', 'title_en', 'body_en', 'url', 'image_url', 'audience_type', 'audience_id',
      'schedule_type', 'scheduled_at', 'recur_interval', 'recur_unit', 'next_run_at', 'status', 'created_by', 'updated_at'],
  },
  defaults: { scheduled_notifications: () => ({ id: `n${Math.random().toString(36).slice(2, 8)}` }) },
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/require-approver', () => ({ requireApprover: async () => ({ denied: null, email: 'staff@example.test' }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'staff' } }) }));
vi.mock('@/lib/push', () => ({ sendPushLocalized: async () => ({ sent: 0 }), resolveAudience: async () => [] }));
vi.mock('@/lib/feed/announce', () => ({ publishAnnouncement: async () => {} }));

const FUTURE = new Date(Date.now() + 3 * 86_400_000).toISOString();
const LATER = new Date(Date.now() + 5 * 86_400_000).toISOString();

const call = async (method: 'POST' | 'PUT', body: unknown) => {
  const mod = await import('@/app/api/notifications/route');
  return mod[method](new Request('http://x/api/notifications', { method, body: JSON.stringify(body) }));
};
const stored = () => db.tables.scheduled_notifications[0] as Record<string, unknown>;

beforeEach(() => {
  for (const t of Object.values(db.tables)) t.length = 0;
});

describe('POST: a scheduled_at that is not a time', () => {
  it.each(['tomorrow', 'not-a-date', 12345])('%s → 400, nothing stored', async (scheduled_at) => {
    const r = await call('POST', { title_he: 'x', body_he: 'y', schedule_type: 'once_at', scheduled_at });
    expect(r.status).toBe(400);
    expect(db.tables.scheduled_notifications).toHaveLength(0);
  });
  it('a real future time is stored with next_run_at = that time', async () => {
    const r = await call('POST', { title_he: 'x', body_he: 'y', schedule_type: 'once_at', scheduled_at: FUTURE });
    expect(r.status).toBe(200);
    expect(stored().next_run_at).toBe(FUTURE);
  });
});

describe('PUT: one schedule field alone keeps the other from the row', () => {
  beforeEach(() => {
    db.tables.scheduled_notifications.push({
      id: 'n1', kind: 'custom', title_he: 'x', body_he: 'y', title_en: null, body_en: null, url: '/dashboard', image_url: null,
      audience_type: 'all', audience_id: null, schedule_type: 'once_at', scheduled_at: FUTURE, recur_interval: null, recur_unit: null,
      next_run_at: FUTURE, status: 'scheduled', created_by: 'staff@example.test', updated_at: null,
    });
  });
  it('a new time alone moves next_run_at to it (was: null, never sent)', async () => {
    const r = await call('PUT', { id: 'n1', scheduled_at: LATER });
    expect(r.status).toBe(200);
    expect(stored().next_run_at).toBe(LATER);
  });
  it('schedule_type alone keeps the stored time (was: now, sent at once)', async () => {
    const r = await call('PUT', { id: 'n1', schedule_type: 'once_at' });
    expect(r.status).toBe(200);
    expect(stored().next_run_at).toBe(FUTURE);
  });
  it('a time that is not a time → 400, row unchanged', async () => {
    const r = await call('PUT', { id: 'n1', scheduled_at: 'tomorrow' });
    expect(r.status).toBe(400);
    expect(stored().next_run_at).toBe(FUTURE);
  });
  it('both fields together still work as before', async () => {
    const r = await call('PUT', { id: 'n1', schedule_type: 'once_at', scheduled_at: LATER });
    expect(r.status).toBe(200);
    expect(stored().next_run_at).toBe(LATER);
  });
});

describe('POST: send now', () => {
  it('is stored with no next_run_at, so the every-minute scanner never sends it a second time', async () => {
    const r = await call('POST', { title_he: 'x', body_he: 'y', schedule_type: 'now' });
    expect(r.status).toBe(200);
    expect(stored().schedule_type).toBe('now');
    expect(stored().next_run_at ?? null).toBeNull();
  });
});
