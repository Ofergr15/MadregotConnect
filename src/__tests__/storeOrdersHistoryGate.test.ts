// ROLE-AUDIT S11: GET /api/store/orders?athleteId=… gave ANY staff account (coach, academy coach)
// someone else's purchase history — totals, prices, items — through `requireCallerForAthlete`.
// Another member's history is money: the super user and a primary admin only, as admin/finance.
// The runner's own history is unchanged. Synthetic data only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';

const RUNNER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const h = vi.hoisted(() => ({ caller: null as unknown as VerifiedCaller, reads: 0 }));

vi.mock('@/lib/auth/self-or-staff', async (orig) => {
  const real = await orig<typeof import('@/lib/auth/self-or-staff')>();
  // The real self-or-staff decision on a test caller (the session read is what is stubbed).
  return {
    ...real,
    requireCallerForAthlete: async (_req: Request, id: string) => ({
      denied: real.mayActFor(h.caller, id) ? null : new Response('{}', { status: 403 }),
      caller: h.caller,
    }),
  };
});
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async () => undefined }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const b: Record<string, unknown> = {};
      for (const k of ['select', 'eq', 'order', 'in']) b[k] = () => b;
      b.then = (res: (v: unknown) => void) => {
        h.reads++;
        if (table === 'store_orders') return res({ data: [{ id: 'o1', status: 'paid', total: 240, created_at: '2026-12-01T10:00:00Z' }], error: null });
        if (table === 'store_order_items') return res({ data: [{ order_id: 'o1', product_name_he: 'חולצה', product_name_en: 'Shirt', size: 'M', color: null, quantity: 2, unit_price: 120 }], error: null });
        return res({ data: null, error: null });
      };
      return b;
    },
  }),
}));

const who = (over: Partial<VerifiedCaller>): VerifiedCaller => ({
  email: 'x@example.test', isSuperUser: false, canApprove: false, isStaff: false, athleteId: OTHER, role: 'runner', isCoreRunner: false, ...over,
});
const history = async (athleteId: string) => {
  const { GET } = await import('@/app/api/store/orders/route');
  return GET(new Request(`http://x/api/store/orders?athleteId=${athleteId}`));
};

beforeEach(() => { h.reads = 0; });

describe('GET /api/store/orders — whose history', () => {
  it('the runner reads their own', async () => {
    h.caller = who({ athleteId: RUNNER });
    const res = await history(RUNNER);
    expect(res.status).toBe(200);
    expect((await res.json()).orders[0]).toMatchObject({ total: 240, items: [{ unitPrice: 120 }] });
  });

  it('a staff account reads its own too (it shops like anyone)', async () => {
    h.caller = who({ athleteId: RUNNER, isStaff: true, role: 'coach' });
    expect((await history(RUNNER)).status).toBe(200);
  });

  it.each([
    ['a club coach', { isStaff: true, role: 'coach' }],
    ['an academy coach', { isStaff: true, role: 'academy_coach' }],
    ['an extra-role admin whose primary role is coach', { isStaff: true, role: 'coach', roles: ['coach', 'admin'] }],
    ['a staff account with no athlete row', { isStaff: true, role: 'coach', athleteId: null }],
  ] as const)('%s gets 403 for another member, and nothing is read', async (_n, over) => {
    h.caller = who(over as Partial<VerifiedCaller>);
    const res = await history(RUNNER);
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain('240');
    expect(h.reads).toBe(0);
  });

  it('another runner gets 403 (unchanged)', async () => {
    h.caller = who({});
    expect((await history(RUNNER)).status).toBe(403);
  });

  it.each([
    ['a primary admin', { isStaff: true, role: 'admin' }],
    ['the super user', { isSuperUser: true, athleteId: null }],
  ] as const)('%s reads another member\'s history', async (_n, over) => {
    h.caller = who(over as Partial<VerifiedCaller>);
    const res = await history(RUNNER);
    expect(res.status).toBe(200);
    expect((await res.json()).orders).toHaveLength(1);
  });
});
