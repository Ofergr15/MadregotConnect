import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FEATURE_KEYS } from '@/lib/features/flags';

/**
 * A50 — GET /api/admin/people says which rows are test accounts (athletes.is_test_account), so the app can label them
 * and list them last in the admins' member search. Only an admin's answer has the field, and only when the column was
 * read: "not read" must never look like "nobody is". The real handler and the real testAccountIds run against a fake
 * Supabase client; synthetic data only.
 */

const ATHLETES = [
  { id: 'a-1', name: 'דנה', role: 'runner', status: 'active', approved: true, extra_roles: [] },
  { id: 'a-2', name: 'בדיקה', role: 'runner', status: 'active', approved: true, extra_roles: [] },
];
let testRead: () => { data: unknown; error: unknown };
let testReads = 0;

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      let columns = '';
      for (const m of ['eq', 'or', 'in', 'gte', 'gt', 'order', 'range', 'limit']) q[m] = () => q;
      q.select = (c: string) => { columns = c; return q; };
      q.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve().then(() => {
        if (table !== 'athletes') return { data: [], error: null };
        if (columns !== 'id, is_test_account') return { data: ATHLETES, error: null };
        testReads += 1;
        return testRead();
      }).then(res, rej);
      return q;
    },
  }),
}));

type Caller = { role: string; roles?: string[]; isStaff: boolean; isSuperUser: boolean };
let caller: Caller;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  requireStaffCaller: async () => ({ denied: null, caller: { email: 'me@madregot.test', athleteId: 'me', ...caller } }),
}));

const { GET } = await import('@/app/api/admin/people/route');
const read = async () => {
  const res = await GET(new Request('https://madregot.app/api/admin/people'));
  return { status: res.status, people: ((await res.json()) as { people: Array<{ id: string; isTestAccount?: boolean }> }).people };
};

beforeEach(() => {
  testReads = 0;
  caller = { role: 'admin', isStaff: true, isSuperUser: false };
  testRead = () => ({ data: [{ id: 'a-2', is_test_account: true }], error: null });
});

describe('A50: test accounts in the people list', () => {
  for (const [who, c] of [
    ['the primary admin', { role: 'admin', isStaff: true, isSuperUser: false }],
    ['an extra-role admin', { role: 'coach', roles: ['coach', 'admin'], isStaff: true, isSuperUser: false }],
    ['the super user', { role: 'runner', isStaff: false, isSuperUser: true }],
  ] as const) {
    it(`${who} gets yes or no on every person`, async () => {
      caller = { ...c, roles: 'roles' in c ? [...c.roles] : undefined };
      const { status, people } = await read();
      expect(status).toBe(200);
      expect(people.map((p) => [p.id, p.isTestAccount])).toEqual([['a-1', false], ['a-2', true]]);
    });
  }

  for (const role of ['coach', 'academy_coach', 'academy_manager']) {
    it(`${role}: no field, and it is not read`, async () => {
      caller = { role, isStaff: true, isSuperUser: false };
      const { status, people } = await read();
      expect(status).toBe(200);
      expect(people).toHaveLength(2);
      for (const p of people) expect(p).not.toHaveProperty('isTestAccount');
      expect(testReads).toBe(0);
    });
  }

  it('a read that fails leaves the field out, and the list still comes', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const broken of [
      () => ({ data: null, error: { code: '57014', message: 'timeout' } }),
      () => { throw new Error('no connection'); },
    ]) {
      testRead = broken;
      const { status, people } = await read();
      expect(status).toBe(200);
      expect(people).toHaveLength(2);
      for (const p of people) expect(p).not.toHaveProperty('isTestAccount');
    }
    vi.restoreAllMocks();
  });
});

describe('the key the iOS app reads as the sign of the new "copy last week"', () => {
  it('stays in the features answer (flags.ts says why)', () => {
    expect(FEATURE_KEYS).toContain('notif_pain_alert_job');
  });
});
