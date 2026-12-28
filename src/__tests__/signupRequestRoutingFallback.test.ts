import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `signup_request` while `notification_routing` (migration 099) is missing.
 *
 * Migrations are pasted in by hand, so a missing table is a real production state. The
 * waiting screen (POST /api/public/signup/status) must then name the people the approval
 * mail goes to, APPROVER_EMAILS, and not an empty list. The other suites mock
 * recipientsForKind; here the REAL routing module runs, so the 42P01 → null → approvers
 * chain is tested end to end. Synthetic names only.
 */
type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
/** What reading notification_routing does: an error code, a throw, or its rows. */
let routing: { code: string } | 'throws' | Row[];
let athleteReads: Array<{ column: string; value: unknown }>;

function query(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  const run = () => {
    if (table === 'notification_routing') {
      if (routing === 'throws') throw new Error('connection refused');
      return Array.isArray(routing) ? { data: routing, error: null } : { data: null, error: routing };
    }
    return { data: (tables[table] || []).filter((r) => filters.every((f) => f(r))), error: null };
  };
  const filter = (column: string, value: unknown, keep: (r: Row) => boolean) => {
    if (table === 'athletes') athleteReads.push({ column, value });
    filters.push(keep);
    return chain;
  };
  const chain: Record<string, unknown> = {
    select: () => chain,
    eq: (c: string, v: unknown) => filter(c, v, (r) => r[c] === v),
    in: (c: string, v: unknown[]) => filter(c, v, (r) => v.includes(r[c])),
    maybeSingle: async () => ({ data: run().data?.[0] ?? null, error: null }),
    then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, bad),
  };
  return chain;
}

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: query }) }));
vi.mock('@/lib/features/server', () => ({ readEnablementRows: async () => ({ rows: [], failed: false }), readClubEnablementRows: async () => ({ rows: [], failed: false }) }));
vi.mock('@/lib/auth/member-session', () => ({ mintMemberSession: vi.fn() }));
const push = {
  localesForAthletes: vi.fn(async () => new Map<string, string>()),
  persistNotifications: vi.fn(async () => undefined),
  sendPushLocalized: vi.fn(async () => ({ sent: 0, byAthlete: {} })),
  subscriptionsForAthletes: vi.fn(async () => [] as unknown[]),
};
vi.mock('@/lib/push', () => push);

const { POST } = await import('@/app/api/public/signup/status/route');
const { __resetRateLimit, hashStatusSecret, newStatusSecret } = await import('@/lib/onboarding/signup-status');
const { notifyStaff } = await import('@/lib/notifications/staff');
const { APPROVER_EMAILS, SUPER_USER_EMAIL } = await import('@/lib/constants');

const ID = '11111111-2222-3333-4444-555555555555';
const SECRET = newStatusSecret();
const approversShown = async () => {
  const res = await POST(new Request('https://x.test/api/public/signup/status', {
    method: 'POST', body: JSON.stringify({ id: ID, secret: SECRET }),
  }));
  expect(res.status).toBe(200);
  return (await res.json()).approvers;
};
const rule = (role: string, enabled: boolean, kind = 'signup_request') => ({ kind, role, enabled });
const approverLookups = () => athleteReads.filter((r) => r.column === 'email' && r.value === APPROVER_EMAILS);

const NAMES = ['Alef Approver', 'Bet Approver', 'Gimel Approver'];

beforeEach(() => {
  __resetRateLimit();
  vi.clearAllMocks();
  athleteReads = [];
  routing = { code: '42P01' };
  tables = {
    signup_requests: [{ id: ID, status: 'pending', created_at: '2026-11-21T07:41:00Z', status_secret_hash: hashStatusSecret(SECRET) }],
    athletes: [
      // An admin who is not an approver: only routing or the push fallback may name them.
      { id: 'admin-1', name: 'Dalet Admin', email: 'admin@example.test', role: 'admin' },
      { id: 'runner-1', name: 'He Runner', email: 'runner@example.test', role: 'runner' },
      // Stored in reverse, so the answer's order can only come from APPROVER_EMAILS.
      ...APPROVER_EMAILS.map((email, i) => ({ id: `approver-${i}`, name: NAMES[i], email, role: 'runner' })).reverse(),
    ],
  };
});

describe('signup_request on the waiting screen: no routing → APPROVER_EMAILS', () => {
  it('names exactly the approvers, in list order, when the table is missing', async () => {
    await expect(approversShown()).resolves.toEqual(['Alef', 'Bet', 'Gimel']);
    expect(approverLookups()).toHaveLength(1);
  });

  it.each<[string, typeof routing]>([
    ['a column is missing (099 half applied)', { code: '42703' }],
    ['the read fails with another error', { code: '57014' }],
    ['the read throws', 'throws'],
    ['the table is empty', []],
    ['only other kinds have rows', [rule('admin', true, 'problem_report')]],
    ['the kind has only a runner row', [rule('runner', true)]],
  ])('falls back the same way when %s', async (_name, state) => {
    routing = state;
    await expect(approversShown()).resolves.toEqual(['Alef', 'Bet', 'Gimel']);
  });

  it('leaves out an approver with no athletes row', async () => {
    tables.athletes = tables.athletes.filter((a) => a.email !== APPROVER_EMAILS[0]);
    await expect(approversShown()).resolves.toEqual(['Bet', 'Gimel']);
  });

  it('does not fall back when the kind is routed to nobody', async () => {
    routing = [rule('admin', false), rule('coach', false), rule('academy_coach', false)];
    await expect(approversShown()).resolves.toEqual([]);
    expect(approverLookups()).toHaveLength(0);
  });

  it('uses the routed people, not the approvers, once the table has rows', async () => {
    tables.athletes.push({ id: 'coach-1', name: 'Vav Coach', email: 'coach@example.test', role: 'coach' });
    routing = [rule('coach', true), rule('admin', false)];
    await expect(approversShown()).resolves.toEqual(['Vav']);
    expect(approverLookups()).toHaveLength(0);
  });
});

describe('signup_request push: its fallback is the admins, not APPROVER_EMAILS', () => {
  it('reaches the admin and the owner when the table is missing', async () => {
    // A different fallback on purpose: staffRecipientIds() dropped APPROVER_EMAILS (see staff.ts).
    await notifyStaff({
      kind: 'signup_request',
      url: '/dashboard/entry-queue?at=mine',
      tag: 'signup-request-x',
      category: 'management',
      copy: () => ({ title: 'x', body: 'y' }),
    });
    const owner = `approver-${APPROVER_EMAILS.indexOf(SUPER_USER_EMAIL)}`;
    expect(push.subscriptionsForAthletes).toHaveBeenCalledWith(['admin-1', owner]);
    expect(approverLookups()).toHaveLength(0);
  });
});
