import { describe, it, expect, vi } from 'vitest';
import type { PodiumProduct, PodiumRound } from '@/lib/podium/model';
import type { OrderRow } from '@/lib/podium/server';

const loadReceived = vi.fn();
vi.mock('@/lib/podium/server', () => ({
  loadOrders: vi.fn(),
  loadProducts: vi.fn(),
  loadReceived: (...a: unknown[]) => loadReceived(...a),
}));

import { receiveView } from '@/lib/podium/receive-server';

const product = (id: string, price: number | null): PodiumProduct => ({
  id, sku: 1, barcode: '', name: id, dept: 'd', url: null, imageUrl: null, price,
  regularPrice: null, deal: null, hidden: false, checkedAt: null, sort: 0,
});
const round: PodiumRound = {
  id: 'r1', title: 't', audience: 'all', audienceIds: [], createdBy: null,
  opensAt: '2026-01-01T00:00:00Z', locksAt: '2026-01-02T00:00:00Z', budget: 10, sentAt: null,
};
const order = (id: string, items: Record<string, number>, over: Partial<OrderRow> = {}): OrderRow => ({
  id, roundId: 'r1', athleteId: id, submittedAt: `2026-01-01T00:00:0${id.length}Z`, approval: 'approved',
  items, updatedAt: '2026-01-01T00:00:00Z', approvedTotal: null, updatedBy: null,
  allocation: null, deliveredAt: null, ...over,
});

const products = [product('a', 5), product('b', 2.5), product('c', null)];

describe('receiveView', () => {
  it('shares what arrived first-come and totals what is missing', async () => {
    const orders = [
      order('o1', { a: 2 }, { submittedAt: '2026-01-01T01:00:00Z' }),
      order('o2', { a: 2, b: 1 }, { submittedAt: '2026-01-01T02:00:00Z' }),
    ];
    loadReceived.mockResolvedValue({ received: { a: 3, b: 1 }, recorded: true });
    const v = await receiveView({} as never, round, { orders, products });
    expect(v.ordered).toEqual({ a: 4, b: 1 });
    expect(v.recorded).toBe(true);
    expect(v.shares.o1.got).toEqual({ a: 2 });
    expect(v.shares.o2.got).toEqual({ a: 1, b: 1 });
    expect(v.shares.o2.missing).toEqual({ a: 1 });
    expect(v.missingItems).toBe(1);
    expect(v.missingValue).toBe(5);
    expect(v.over).toEqual([]);
    expect(v.shares.o1.manual).toBe(false);
  });

  it('leaves drafts and rejected orders out', async () => {
    const orders = [
      order('draft', { a: 1 }, { submittedAt: null }),
      order('rej', { a: 1 }, { approval: 'rejected' }),
    ];
    loadReceived.mockResolvedValue({ received: {}, recorded: false });
    const v = await receiveView({} as never, round, { orders, products });
    expect(v.shares).toEqual({});
    expect(v.ordered).toEqual({});
    expect(v.missingItems).toBe(0);
  });

  it('flags a hand-set share that exceeds what arrived, and marks it manual', async () => {
    const orders = [order('o1', { a: 1 }, { allocation: { a: 4 }, deliveredAt: '2026-01-05T00:00:00Z' })];
    loadReceived.mockResolvedValue({ received: { a: 1 }, recorded: true });
    const v = await receiveView({} as never, round, { orders, products });
    expect(v.over).toEqual(['a']);
    expect(v.shares.o1.manual).toBe(true);
    expect(v.shares.o1.deliveredAt).toBe('2026-01-05T00:00:00Z');
  });

  it('values missing items at 0 when the product has no price, and rounds to cents', async () => {
    const orders = [order('o1', { c: 3, b: 1 })];
    loadReceived.mockResolvedValue({ received: {}, recorded: true });
    const v = await receiveView({} as never, round, { orders, products });
    expect(v.missingItems).toBe(4);
    expect(v.missingValue).toBe(2.5);
  });

  it('charges the runner only what exceeds their own budget', async () => {
    const orders = [order('o1', { a: 3 })];
    loadReceived.mockResolvedValue({ received: { a: 3 }, recorded: true });
    const v = await receiveView({} as never, { ...round, budgets: { o1: 12 } }, { orders, products });
    expect(v.shares.o1.owes).toBe(3);
  });
});
