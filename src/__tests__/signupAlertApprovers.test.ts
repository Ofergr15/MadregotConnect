// "Somebody is waiting" goes to the people who can approve them (lib/notifications/approvers),
// through the real notifyStaff and routing on an in-memory database. Synthetic people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createMemoryDb } from './helpers/memory-db';
import { APPROVER_EMAILS } from '@/lib/constants';

const COLS = ['id', 'name', 'email', 'status', 'role', 'extra_roles', 'is_approver', 'is_super_user', 'is_test'];
let mem = createMemoryDb({ schema: {} });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
let routed: string[] | null = null;
vi.mock('@/lib/notifications/routing', async (orig) => ({ ...(await orig<object>()), recipientsForKind: async () => routed }));
vi.mock('@/lib/athletes/test-accounts', async (orig) => ({ ...(await orig<object>()), isTestAccount: async () => false }));
const push = {
  localesForAthletes: vi.fn(async () => new Map<string, string>()),
  persistNotifications: vi.fn(async (_r: unknown) => undefined),
  sendPushLocalized: vi.fn(async () => ({ sent: 0, byAthlete: {} })),
  subscriptionsForAthletes: vi.fn(async (_ids: string[]) => [] as unknown[]),
};
vi.mock('@/lib/push', () => push);
const { onlyApprovers } = await import('@/lib/notifications/approvers');
const { notifyStaff } = await import('@/lib/notifications/staff');

const person = (id: string, over = {}) => ({ id, name: id, email: `${id}@x`, status: 'active', role: 'admin', extra_roles: [], is_approver: false, is_super_user: false, is_test: false, ...over });
const seed = (cols = COLS) => {
  mem = createMemoryDb({ schema: { athletes: cols } });
  const all = [person('admin'), person('approver', { is_approver: true }), person('listed', { email: APPROVER_EMAILS[0].toUpperCase() }), person('left', { is_approver: true, status: 'removed' })];
  mem.tables.athletes.push(...all.map((p) => Object.fromEntries(Object.entries(p).filter(([k]) => cols.includes(k)))));
};
const only = (ids: string[]) => onlyApprovers(mem.client as never, ids);

beforeEach(() => { vi.clearAllMocks(); vi.spyOn(console, 'error').mockImplementation(() => {}); routed = null; seed(); });

describe('who is left on the list', () => {
  it('the flag or the approver address; an admin with neither, and somebody who left, are off', async () => {
    expect(await only(['admin', 'approver', 'listed', 'left'])).toEqual(['approver', 'listed']);
  });

  // Push drops every account that is not active (push.ts), so such an approver is not somebody who hears.
  it.each(['disconnected', 'paused', 'removed', null])('the only approver is not active (%s): everybody hears, not nobody', async (status) => {
    mem.tables.athletes.find((a) => a.id === 'approver')!.status = status;
    expect(await only(['admin', 'approver'])).toEqual(['admin', 'approver']);
    expect(await only(['admin', 'approver', 'listed'])).toEqual(['listed']);
  });

  it('nobody who can approve: as before, everybody', async () => {
    expect(await only(['admin', 'left'])).toEqual(['admin', 'left']);
  });

  it('routed to nobody stays nobody', async () => {
    expect(await only([])).toEqual([]);
    expect(mem.log).toEqual([]);
  });

  it('nobody is added', async () => {
    expect(await only(['admin', 'listed'])).toEqual(['listed']);
  });

  it('before migration 084: by the address alone', async () => {
    seed(COLS.filter((c) => c !== 'is_approver'));
    expect(await only(['admin', 'approver', 'listed'])).toEqual(['listed']);
  });

  it('a list that cannot be read: as before', async () => {
    const down = { from: () => ({ select: () => ({ in: async () => ({ data: null, error: { code: '57014' } }) }) }) };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await onlyApprovers(down as never, ['admin', 'approver'])).toEqual(['admin', 'approver']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('notifications.approvers'));
    expect(await onlyApprovers({ from: () => { throw new Error('down'); } } as never, ['admin'])).toEqual(['admin']);
  });
});

describe('the alert', () => {
  const send = (over = {}) => notifyStaff({ kind: 'signup_request', url: '/x', tag: 't', category: 'management', copy: () => ({ title: 'a', body: 'b' }), ...over });

  it('reaches the approvers only; another kind reaches everybody routed, as before', async () => {
    routed = ['admin', 'approver', 'listed'];
    expect((await send({ approversOnly: true })).recipients).toBe(2);
    expect(push.subscriptionsForAthletes.mock.calls[0][0]).toEqual(['approver', 'listed']);
    expect((await send()).recipients).toBe(3);
  });

  it('nobody routed can approve: everybody routed hears it', async () => {
    routed = ['admin'];
    expect((await send({ approversOnly: true })).recipients).toBe(1);
  });

  it('never widens who may hear a pain report: that rule still runs last, and may leave nobody', async () => {
    routed = ['admin', 'approver'];
    // onlyApprovers hands a list back whole when nobody on it can approve; `narrow` must still cut it.
    expect((await send({ kind: 'feedback_alert', approversOnly: true, narrow: async () => [] })).recipients).toBe(0);
    expect((await send({ kind: 'feedback_alert', narrow: async () => ['admin'] })).recipients).toBe(1);
    expect(push.subscriptionsForAthletes.mock.calls.map((c) => c[0])).toEqual([['admin']]);
    expect(readFileSync('src/app/api/workout-feedback/route.ts', 'utf8')).not.toMatch(/approversOnly/);
  });

  it('is asked for by every sender of it', () => {
    for (const f of ['src/app/api/public/signup/route.ts', 'src/lib/signup-queue.ts', 'src/lib/onboarding/pending-reminder.ts']) {
      const src = readFileSync(f, 'utf8');
      expect(src.match(/kind: 'signup_request',\n\s*approversOnly: true/g)?.length, f).toBe(src.match(/kind: 'signup_request'/g)?.length);
    }
  });
});

it('the readiness screen names the people the alert really reaches', async () => {
  const { readiness } = await import('@/lib/testing/readiness');
  /** Every table empty but the two this check reads. */
  const rows: Record<string, unknown[]> = {
    notification_routing: ['signup_request', 'academy_applicant'].map((kind) => ({ kind, role: 'admin', enabled: true })),
    athletes: mem.tables.athletes,
  };
  const db = { from: (t: string) => {
    const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows[t] ?? [], error: null }).then(ok) };
    for (const m of ['select', 'eq', 'in', 'or', 'order', 'limit', 'contains', 'is', 'not', 'gte']) q[m] = () => q;
    q.maybeSingle = async () => ({ data: null, error: null });
    return q;
  } };
  const checks = await readiness(db as never, { superUserEmail: 'approver@x', flags: { setupGate: true, joinUnified: true } });
  const detail = (label: string) => checks.find((c) => c.label === label)!.detail;
  expect(detail('התראה על בקשת הרשמה')).toBe('מגיעה אל: approver, listed');
  expect(detail('התראה על מועמד לאקדמיה')).toContain('admin');
});
