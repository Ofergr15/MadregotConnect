import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * GET /api/admin/partner-orders — who may read it, what it selects (never commission),
 * the CSV download, and that a failed read is a 500 rather than an empty page.
 * Synthetic rows only.
 */

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r) }));

let result: { data: unknown; error: unknown };
const select = vi.fn();
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => ({
      select: (cols: string) => { select(cols); return { order: async () => result }; },
    }),
  }),
}));

const { GET } = await import('@/app/api/admin/partner-orders/route');
const call = (q = '') => GET(new Request(`http://x/api/admin/partner-orders${q}`));

const ROWS = [
  { partner: 'Shop A', via: null, order_number: '1001', amount: 100, ordered_at: '2026-11-02T10:00:00Z' },
  { partner: 'Shop B', via: 'code', order_number: 'a,"b"', amount: 50, ordered_at: '2026-11-05T10:00:00Z' },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'a1', isSuperUser: false, role: 'admin' } });
  result = { data: ROWS, error: null };
});

describe('GET /api/admin/partner-orders', () => {
  it('passes the auth refusal straight through and reads nothing', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: new Response('no', { status: 401 }), caller: null });
    expect((await call()).status).toBe(401);
    expect(select).not.toHaveBeenCalled();
  });

  // ROLE-AUDIT S12: money, so the primary admin or the super user only (as /api/admin/finance).
  // A member on the club_managers list sees the rest of "מדרגות במספרים", not these amounts.
  it.each([
    ['a club manager (runner on the club_managers list)', { role: 'runner' }],
    ['a coach', { role: 'coach' }],
    ['an extra-role admin', { role: 'coach', roles: ['coach', 'admin'] }],
  ])('is 403 for %s and reads nothing', async (_label, extra) => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'a1', isSuperUser: false, ...extra } });
    expect((await call()).status).toBe(403);
    expect((await call('?format=csv')).status).toBe(403);
    expect(select).not.toHaveBeenCalled();
  });

  it('the super user reads it', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: null, isSuperUser: true, role: null } });
    expect((await call()).status).toBe(200);
  });

  it('never selects the commission column', async () => {
    await call();
    expect(select).toHaveBeenCalledTimes(1);
    expect(select.mock.calls[0][0]).not.toMatch(/commission/i);
  });

  it('answers the summary as JSON', async () => {
    const res = await call();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.count).toBe(2);
    expect(body.total).toBe(150);
    expect(body.orders[0].partner).toBe('Shop B'); // newest first
  });

  it('?format=csv downloads every order, escaped, as an attachment', async () => {
    const res = await call('?format=csv');
    expect(res.headers.get('Content-Type')).toContain('text/csv');
    expect(res.headers.get('Content-Disposition')).toContain('attachment');
    const text = await res.text();
    expect(text.split('\n')[0]).toBe('date,time,partner,store,order_number,amount_ils');
    expect(text).toContain('"a,""b"""');
    expect(text).not.toMatch(/commission/i);
  });

  it('an empty table is an empty summary, not an error', async () => {
    result = { data: null, error: null };
    const res = await call();
    expect(res.status).toBe(200);
    expect((await res.json()).count).toBe(0);
  });

  it('a failed read is a 500 that does not leak the database message', async () => {
    result = { data: null, error: { message: 'relation "partner_orders" secret detail' } };
    const res = await call();
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('secret detail');
  });
});
