import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { fakeDb, newHarnessState } from './helpers/notifSenderHarness';

/** Own deletions that were cut off: one number to the staff, once a day, behind `deletion_left_open_notice`. The real tick; nothing is sent. */
const h = vi.hoisted(() => ({} as ReturnType<typeof import('./helpers/notifSenderHarness').newHarnessState>));
const told = vi.hoisted(() => [] as Array<{ kind: string; tag: string; body: string }>);
vi.mock('@/lib/push', async (orig) => (await import('./helpers/notifSenderHarness')).pushMock(await orig(), h));
vi.mock('@/lib/notifications/staff', async (orig) => ({ ...(await orig<object>()), notifyStaff: async (o: { kind: string; tag: string; copy: (l: 'he') => { body: string }; onStart?: () => void }) => {
  o.onStart?.();
  told.push({ kind: o.kind, tag: o.tag, body: o.copy('he').body });
  return { recipients: 1, sent: 1 };
} }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => (globalThis as { __db?: unknown }).__db }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));

import { SELF_DELETE_BLOCKED_REASON, SELF_DELETE_REASON, SELF_DELETE_UNFINISHED_REASON, SELF_DELETE_UNREAD_REASON } from '@/lib/account/self-delete';
import { leftOpenCopy, selfDeletionsLeftOpen } from '@/lib/account/left-open';

const NOW = '2026-12-01T07:00:00Z'; // 09:00 Israel
const ago = (min: number) => new Date(Date.parse(NOW) - min * 60_000).toISOString();
const row = (id: string, reason: string | null, created_at: string, handled_at: string | null = null, status = 'pending') => ({ id, athlete_id: `secret-${id}`, reason, status, created_at, handled_at });
let mem: ReturnType<typeof createMemoryDb>;
let down = false;
let logged: string[];

beforeEach(() => {
  Object.assign(h, newHarnessState());
  told.length = 0; down = false; logged = [];
  delete process.env.CRON_SECRET;
  for (const m of ['info', 'error', 'log', 'warn'] as const) vi.spyOn(console, m).mockImplementation((...a) => { logged.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
  mem = createMemoryDb({
    schema: {
      scheduled_notifications: ['id', 'kind', 'title_he', 'body_he', 'title_en', 'body_en', 'url', 'audience_type', 'audience_id', 'schedule_type', 'status', 'last_sent_at', 'next_run_at', 'sent_count', 'created_by', 'created_at', 'updated_at'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled'],
      account_deletion_requests: ['id', 'athlete_id', 'reason', 'status', 'created_at', 'handled_at'],
    },
    unique: { scheduled_notifications: [['id']] },
  });
  mem.tables.feature_enablements = [{ feature: 'deletion_left_open_notice', scope_type: 'club', scope_id: '*', enabled: true }];
  mem.tables.scheduled_notifications = [];
  mem.tables.account_deletion_requests = [
    row('cut', SELF_DELETE_UNFINISHED_REASON, ago(90)),
    row('faces', `${SELF_DELETE_BLOCKED_REASON}\nmoving away`, ago(600)),
    row('asked', 'please delete me', ago(6000)), row('asked-2', null, ago(6000)),
    row('fresh', SELF_DELETE_UNFINISHED_REASON, ago(20)),
    row('reopened-now', SELF_DELETE_UNFINISHED_REASON, ago(9000), ago(1)),
    row('done', SELF_DELETE_UNFINISHED_REASON, ago(300), ago(200), 'done'), row('done-2', SELF_DELETE_REASON, ago(300), ago(200), 'done'),
  ];
  const base = fakeDb({ athlete_activities: [{ id: 'r1' }] }) as { from: (t: string) => unknown };
  (globalThis as { __db?: unknown }).__db = new Proxy(base, { get: (x, p) => (p !== 'from' ? (x as unknown as Record<string | symbol, unknown>)[p] : (t: string) => {
    if (t === 'account_deletion_requests' && down) throw new Error('secret-cut could not be read');
    return ['account_deletion_requests', 'feature_enablements', 'scheduled_notifications'].includes(t) ? mem.client.from(t) : base.from(t);
  }) });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const tick = async (at = NOW) => {
  vi.setSystemTime(new Date(at));
  await (await import('@/app/api/cron/tick/route')).GET(new Request('http://localhost/api/cron/tick'));
};
const notices = () => told.filter((t) => t.tag === 'account-deletions-left-open');

describe('own deletions left open', () => {
  it('counts only the server\'s own open rows, older than an hour, also when an old request was opened again', async () => {
    expect(await selfDeletionsLeftOpen(mem.client as never, new Date(NOW))).toBe(2);
    expect(await selfDeletionsLeftOpen(mem.client as never, new Date(Date.parse(NOW) + 3_600_000))).toBe(4);
  });

  it('counts one whose face rows were not read', async () => {
    mem.tables.account_deletion_requests = [row('unread', SELF_DELETE_UNREAD_REASON, ago(90))];
    expect(await selfDeletionsLeftOpen(mem.client as never, new Date(NOW))).toBe(1);
  });

  it('one notice a day to the staff, with a number and nothing else; the rows stay as they are', async () => {
    const before = JSON.stringify(mem.tables.account_deletion_requests);
    await tick(); await tick('2026-12-01T07:05:00Z'); await tick('2026-12-01T09:00:00Z');
    expect(notices()).toEqual([{ kind: 'account_delete_request', tag: 'account-deletions-left-open', body: leftOpenCopy('he', 2).body }]);
    expect(notices()[0].body).toMatch(/^2 /);
    await tick('2026-12-02T07:00:00Z');
    expect(notices()).toHaveLength(2);
    expect(JSON.stringify(mem.tables.account_deletion_requests)).toBe(before);
  }, 60_000);

  it('switch off, or none open: nothing', async () => {
    mem.tables.feature_enablements = [];
    down = true; // and nothing is read
    await tick();
    expect(logged.join()).not.toContain('own deletions left open');
    down = false;
    mem.tables.feature_enablements = [{ feature: 'deletion_left_open_notice', scope_type: 'club', scope_id: '*', enabled: true }];
    mem.tables.account_deletion_requests = [row('asked', 'please delete me', ago(6000))];
    await tick('2026-12-01T07:05:00Z');
    expect(notices()).toEqual([]);
  }, 60_000);

  it('a failed read: no notice, logged without its text, and the next run of the hour asks again', async () => {
    down = true;
    await tick();
    expect(notices()).toEqual([]);
    expect(logged.join('\n')).toContain('own deletions left open');
    expect(logged.join('\n')).not.toContain('secret-');
    down = false;
    await tick('2026-12-01T07:05:00Z');
    expect(notices()).toHaveLength(1);
  }, 60_000);
});
