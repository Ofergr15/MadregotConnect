import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * GET /api/admin/entry-queue when the applicants with no account could not be read. The list came back empty with a 200,
 * which the screen shows as "nobody is waiting"; both app versions know a failure only by the status. Synthetic data only.
 */
const APPLICANT = '33333333-3333-4333-8333-333333333333';
const TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' };
/** Error of the n-th read of the applicants (1, 2, …). */
let errorOf: (n: number, cols: string) => unknown = () => null;
let reads = 0;
function from(table: string) {
  let cols = '';
  const b: Record<string, unknown> = {};
  for (const m of ['eq', 'not', 'in', 'order', 'range', 'is']) b[m] = () => b;
  b.select = (c: string) => { cols = c; return b; };
  const answer = () => {
    if (table !== 'signup_requests' || cols.includes('notify_email')) return { data: [], error: null };
    if (cols.includes('full_name')) return { data: [{ id: APPLICANT, full_name: 'מצטרפת' }], error: null };
    const error = errorOf(++reads, cols);
    return error ? { data: null, error } : { data: [{ id: APPLICANT, email: 'stranger@example.com', created_at: '2026-12-20T08:00:00Z', group_id: null, athlete_id: null }], error: null };
  };
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve().then(answer).then(res, rej);
  return b;
}
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ from, auth: { admin: { listUsers: async () => ({ data: { users: [] }, error: null }) } } }),
}));
vi.mock('@/lib/sentry/report-route-error', () => ({ reportRouteError: () => {} }));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<typeof import('@/lib/maintenance')>()), readMaintenance: async () => ({ on: false, allow: [] }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'admin', email: 'staff@example.com', isStaff: true, isSuperUser: false, canApprove: true, role: 'admin' } }),
}));
const { GET } = await import('@/app/api/admin/entry-queue/route');
const get = () => GET(new Request('http://x/api/admin/entry-queue'));

beforeEach(() => { reads = 0; errorOf = () => null; vi.spyOn(console, 'error').mockImplementation(() => {}); });

describe('applicants with no account', () => {
  it('not read: a failure, not "nobody is waiting"', async () => {
    errorOf = () => TIMEOUT;
    expect((await get()).status).toBe(500);
  });

  it('one bad read is asked again', async () => {
    errorOf = (n) => (n === 1 ? TIMEOUT : null);
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.json()).orphanRequests.map((r: { id: string }) => r.id)).toEqual([APPLICANT]);
  });

  it('a database without the source column, or without the table, is as before', async () => {
    errorOf = (_n, cols) => (cols.includes('source') ? { code: '42703', message: 'column signup_requests.source does not exist' } : null);
    expect((await (await get()).json()).orphanRequests).toHaveLength(1);
    errorOf = () => ({ code: '42P01', message: 'relation "signup_requests" does not exist' });
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.json()).orphanRequests).toEqual([]);
  });
});
