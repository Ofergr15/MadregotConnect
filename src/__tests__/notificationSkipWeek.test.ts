import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * "Not this week" on a repeating notification cancelled the whole series. PUT /api/notifications with `skip_week` moves
 * only its next run, past the week. Nothing is sent here: the pushes are stubbed.
 */
let onUpdate: () => void = () => {};
let readFails = false;
const db = createMemoryDb({
  schema: { scheduled_notifications: ['id', 'kind', 'title_he', 'audience_type', 'status', 'schedule_type', 'scheduled_at', 'next_run_at', 'last_sent_at', 'recur_interval', 'recur_unit', 'updated_at'] },
  fail: (q) => {
    if (q.op === 'update') onUpdate();
    return q.op === 'select' && readFails ? { code: '57014', message: 'timeout' } : null;
  },
});
let approver = true;
const h = vi.hoisted(() => ({ sent: vi.fn(async () => ({ sent: 0 })) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/require-approver', () => ({ requireApprover: async () => (approver ? { denied: null, email: 'staff@example.test' } : { denied: new Response('{}', { status: 403 }) }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'staff' } }) }));
vi.mock('@/lib/push', () => ({ sendPushLocalized: h.sent, resolveAudience: async () => [] }));
vi.mock('@/lib/notifications/send', () => ({ sendNotification: h.sent }));
vi.mock('@/lib/feed/announce', () => ({ publishAnnouncement: async () => {} }));
const { PUT } = await import('@/app/api/notifications/route');
const { runAfterWeek } = await import('@/lib/notifications/scheduling');

const WEEK = '2026-11-22';
const row = () => db.tables.scheduled_notifications[0] as Record<string, unknown>;
const add = (over: object = {}) => db.tables.scheduled_notifications.push({
  id: 'n', kind: 'custom', title_he: 't', audience_type: 'all', status: 'scheduled', schedule_type: 'recurring', scheduled_at: '2026-11-10T06:00:00.000Z',
  next_run_at: '2026-11-24T06:00:00.000Z', last_sent_at: '2026-11-17T06:00:00.000Z', recur_interval: 1, recur_unit: 'week', updated_at: 'before', ...over,
});
const skip = async (skip_week: unknown = WEEK) => {
  const res = await PUT(new Request('http://x/api/notifications', { method: 'PUT', body: JSON.stringify({ id: 'n', skip_week }) }));
  return { status: res.status, body: await res.json() };
};

beforeEach(() => {
  db.tables.scheduled_notifications.length = 0;
  onUpdate = () => {}; readFails = false; approver = true; h.sent.mockClear();
  vi.useFakeTimers({ now: new Date('2026-11-22T10:00:00Z'), toFake: ['Date'] });
});
afterEach(() => { expect(h.sent).not.toHaveBeenCalled(); vi.useRealTimers(); });

describe('PUT /api/notifications with skip_week', () => {
  it('a weekly one: next week at its own hour, and the series goes on', async () => {
    add();
    expect(await skip()).toEqual({ status: 200, body: { skipped: true, next_run_at: '2026-12-01T06:00:00.000Z' } });
    expect(row()).toMatchObject({ status: 'scheduled', schedule_type: 'recurring', next_run_at: '2026-12-01T06:00:00.000Z', last_sent_at: '2026-11-17T06:00:00.000Z' });
  });

  it('a daily one: every day left of the week, back on Sunday', async () => {
    add({ recur_unit: 'day', next_run_at: '2026-11-23T06:00:00.000Z' });
    await skip();
    expect(row().next_run_at).toBe('2026-11-29T06:00:00.000Z');
  });

  it('a second tap does not skip another week', async () => {
    add();
    await skip();
    expect(await skip()).toEqual({ status: 200, body: { skipped: true, next_run_at: '2026-12-01T06:00:00.000Z' } });
    expect(row().next_run_at).toBe('2026-12-01T06:00:00.000Z');
  });

  it('sent by the tick between the read and the write: said, not written over', async () => {
    add();
    onUpdate = () => { row().next_run_at = '2026-12-01T06:00:00.000Z'; row().last_sent_at = 'now'; };
    expect(await skip()).toMatchObject({ status: 409, body: { code: 'changed-meanwhile' } });
    expect(row()).toMatchObject({ next_run_at: '2026-12-01T06:00:00.000Z', updated_at: 'before' });
  });

  it('a week after the next send: refused, so that send is not lost', async () => {
    add();
    expect(await skip('2026-11-29')).toMatchObject({ status: 409, body: { code: 'earlier-send-waiting' } });
    expect(row().next_run_at).toBe('2026-11-24T06:00:00.000Z');
  });

  it.each<[string, object]>([['one time', { schedule_type: 'once_at' }], ['cancelled', { status: 'cancelled' }], ['of another kind', { kind: 'survey_reminder' }], ['with no step', { recur_interval: null }]])('one that is %s: refused, unchanged', async (_what, over) => {
    add(over);
    const before = JSON.stringify(row());
    expect(await skip()).toMatchObject({ status: 409, body: { code: 'not-repeating' } });
    expect(JSON.stringify(row())).toBe(before);
  });

  it('a bad week, no such row, a failed read, not an approver: nothing changes', async () => {
    add();
    const before = JSON.stringify(row());
    for (const w of ['2026-11-24', 'soon', null, 5]) expect((await skip(w)).status).toBe(400);
    readFails = true;
    expect((await skip()).status).toBe(500);
    readFails = false; approver = false;
    expect((await skip()).status).toBe(403);
    expect(JSON.stringify(row())).toBe(before);
    approver = true; db.tables.scheduled_notifications.length = 0;
    expect((await skip()).status).toBe(404);
  });
});

describe('runAfterWeek', () => {
  const at = (next_run_at: string, week: string, recur_interval = 1, recur_unit = 'week') => runAfterWeek({ next_run_at, recur_interval, recur_unit }, week, Date.parse('2026-10-19T00:00:00Z'));
  it('keeps the Israeli hour over the clock change', () => {
    expect(at('2026-10-20T05:00:00.000Z', '2026-10-18')).toEqual({ nextRunAt: '2026-10-27T06:00:00.000Z' });
  });
  it('every two weeks: two weeks on', () => {
    expect(at('2026-11-24T06:00:00.000Z', WEEK, 2)).toEqual({ nextRunAt: '2026-12-08T06:00:00.000Z' });
  });
  it('the week is the Israeli one: Saturday 23:30 is in it, Sunday 00:30 is not', () => {
    expect(at('2026-11-28T21:30:00.000Z', WEEK)).toEqual({ nextRunAt: '2026-12-05T21:30:00.000Z' });
    expect(at('2026-11-28T22:30:00.000Z', WEEK)).toEqual({ nextRunAt: null });
    expect(at('2026-11-21T22:30:00.000Z', WEEK)).toEqual({ nextRunAt: '2026-11-28T22:30:00.000Z' });
  });
});
