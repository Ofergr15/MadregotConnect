import { describe, expect, it, vi, beforeEach } from 'vitest';

/**
 * GET /api/academy/payments?mode=eligible — the hub's cheap "may I open payments?".
 *
 * The hub used to fetch the whole board (roster, billing, payments, coach pay) only to look at
 * the status code. This answers from the verified caller alone, with the SAME rule as the board
 * (super user or admin), and reads nothing from the database. The full GET is unchanged.
 */
const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r) }));
const dbTouched = vi.fn();
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => { dbTouched(); throw new Error('the eligibility answer must not read the database'); },
}));

const { GET } = await import('@/app/api/academy/payments/route');
const get = (q: string) => GET(new Request(`http://x/api/academy/payments?${q}`));
const as = (caller: Record<string, unknown>) => resolveVerifiedCaller.mockResolvedValue({ denied: null, caller });

beforeEach(() => { resolveVerifiedCaller.mockReset(); dbTouched.mockReset(); });

describe('GET /api/academy/payments?mode=eligible', () => {
  it('a manager (admin / super user) may pay, without a single database read', async () => {
    for (const c of [{ athleteId: 'boss', role: 'admin', isSuperUser: false }, { athleteId: 'su', role: 'runner', isSuperUser: true }]) {
      as(c);
      const res = await get('mode=eligible');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ mayPay: true });
      expect(res.headers.get('cache-control')).toBe('private, no-store');
    }
    expect(dbTouched).not.toHaveBeenCalled();
  });

  it('a coach or a trainee gets mayPay:false with a reason — the same rule as the board', async () => {
    for (const c of [{ athleteId: 'c1', role: 'academy_coach', isStaff: true, isSuperUser: false }, { athleteId: 'a1', role: 'runner', isSuperUser: false }]) {
      as(c);
      const res = await get('mode=eligible');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ mayPay: false, reason: 'not_manager' });
      // …and the board itself still refuses them.
      expect((await get('period=2026-12-01')).status).toBe(403);
    }
    expect(dbTouched).not.toHaveBeenCalled();
  });

  it('no verified session → the same denial as the board', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 }), caller: null });
    expect((await get('mode=eligible')).status).toBe(401);
  });
});
