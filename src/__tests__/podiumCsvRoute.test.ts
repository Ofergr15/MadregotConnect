import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * GET /api/admin/podium/csv — the Podium order file. Staff only; a missing round is 404; rejected
 * and unsent orders stay out of the totals; the filename carries the round's open date.
 * All data here is synthetic.
 */

const requireStaffCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireStaffCaller: (req: Request) => requireStaffCaller(req),
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));

const loadRound = vi.fn();
const loadOrders = vi.fn();
const loadProducts = vi.fn();
vi.mock('@/lib/podium/server', () => ({
  loadRound: (...a: unknown[]) => loadRound(...a),
  loadOrders: (...a: unknown[]) => loadOrders(...a),
  loadProducts: (...a: unknown[]) => loadProducts(...a),
}));
vi.mock('@/lib/podium/receive-server', () => ({ receiveView: vi.fn() }));

const { GET } = await import('@/app/api/admin/podium/csv/route');

const get = (qs = '') => GET(new Request(`http://x/api/admin/podium/csv${qs}`));

const product = (id: string, sku: number, sort: number) => ({
  id, sku, barcode: `700${sku}`, name: `Synthetic Gel ${id}`, dept: 'Nutrition', sort,
  url: null, imageUrl: null, price: 10, regularPrice: 12, deal: null, hidden: false, checkedAt: null,
});

const order = (id: string, items: Record<string, number>, over: Record<string, unknown> = {}) => ({
  id, athleteId: null, label: null, items, submittedAt: '2026-12-10T08:00:00Z', approval: 'approved', ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  requireStaffCaller.mockResolvedValue({ denied: null, caller: { role: 'coach', isStaff: true } });
  loadRound.mockResolvedValue({ id: 'r1', title: 'Synthetic round', opensAt: '2026-12-05T06:00:00Z' });
  loadProducts.mockResolvedValue([product('p2', 2, 2), product('p1', 1, 1), product('p3', 3, 3)]);
  loadOrders.mockResolvedValue([]);
});

describe('GET /api/admin/podium/csv', () => {
  it('returns the gate\'s answer for a caller who is not staff, before touching data', async () => {
    requireStaffCaller.mockResolvedValue({ denied: new Response('no', { status: 403 }), caller: null });
    const res = await get('?round=r1');
    expect(res.status).toBe(403);
    expect(loadRound).not.toHaveBeenCalled();
  });

  it('is 404 without a round param or for an unknown round', async () => {
    expect((await get()).status).toBe(404);
    expect(loadRound).not.toHaveBeenCalled();
    loadRound.mockResolvedValue(null);
    expect((await get('?round=nope')).status).toBe(404);
  });

  it('sums sent orders by product, skips rejected and unsent ones, and lists in catalog order', async () => {
    loadOrders.mockResolvedValue([
      order('o1', { p1: 2, p2: 1 }),
      order('o2', { p1: 3 }),
      order('o3', { p3: 9 }, { approval: 'rejected' }),
      order('o4', { p3: 7 }, { submittedAt: null }),
    ]);
    const res = await get('?round=r1');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('Content-Disposition')).toBe('attachment; filename="madregot-podium-2026-12-05.csv"');
    const lines = (await res.text()).replace(/^\uFEFF/, '').trim().split('\r\n');
    expect(lines).toHaveLength(3); // header + p1 + p2; p3 only appears in dropped orders
    expect(lines[1]).toContain('7001');
    expect(lines[1].endsWith(',5')).toBe(true);
    expect(lines[2]).toContain('7002');
    expect(lines[2].endsWith(',1')).toBe(true);
  });

  it('answers a header-only file for a round with no orders', async () => {
    const lines = (await (await get('?round=r1')).text()).replace(/^\uFEFF/, '').trim().split('\r\n');
    expect(lines).toHaveLength(1);
  });
});
