// Saving a Podium order writes the new quantities first and only then removes what left it. A write that failed leaves
// the order as it was, and at no moment is an order that has items without any. Synthetic data; nothing is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { saveOrder, loadProducts, toRound } from '@/lib/podium/server';
import { podiumDb } from './helpers/podiumDb';

const SENT = '2026-11-02T00:00:00Z';
let mem: ReturnType<typeof podiumDb>;
/** `op table` → how many times in a row it fails. */
let fails: Record<string, number> = {};
/** The number of items of order o1 after each step on the database. */
let sizes: number[] = [];
const lines = (id: string) => mem.tables.podium_order_items.filter((i) => i.order_id === id);
const cart = (id = 'o1') => Object.fromEntries(lines(id).map((i) => [i.product_id, i.quantity]));
const client = {
  from(table: string) {
    const q = (mem.client as unknown as { from: (t: string) => Record<string, (...a: unknown[]) => unknown> }).from(table);
    for (const op of ['insert', 'update', 'delete', 'upsert']) {
      const was = q[op].bind(q);
      q[op] = (...a) => {
        const b = was(...a) as { then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => unknown };
        const key = `${op} ${table}`;
        if (fails[key] > 0) {
          fails[key] -= 1;
          b.then = (ok) => ok({ data: null, error: { code: '57014', message: 'timeout' } });
        } else {
          const then = b.then.bind(b);
          b.then = (ok, bad) => then((v) => { sizes.push(lines('o1').length); return ok(v); }, bad);
        }
        return b;
      };
    }
    return q;
  },
} as never;
const save = async (items: Record<string, number>, over: object = {}) =>
  saveOrder(client, { round: toRound(mem.tables.podium_rounds[0]), athleteId: 'a1', items, products: await loadProducts(client), by: 'a1', ...over });

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mem = podiumDb(); mem.round(); fails = {}; sizes = [];
  mem.tables.podium_orders.push({ id: 'o1', round_id: 'r1', athlete_id: 'a1', submitted_at: SENT, approval: 'none', updated_at: SENT });
  mem.tables.podium_order_items.push({ order_id: 'o1', product_id: 'p1', quantity: 3 }, { order_id: 'other', product_id: 'p1', quantity: 9 });
});

describe('saving a Podium order', () => {
  it('a full swap of the cart never passes through an empty order, and touches no other order', async () => {
    expect((await save({ p2: 2 })).items).toEqual({ p2: 2 });
    expect(cart()).toEqual({ p2: 2 });
    expect(Math.min(...sizes)).toBeGreaterThan(0);
    expect(cart('other')).toEqual({ p1: 9 });
  });
  it('the items were not written: the order is as it was, and not marked sent again', async () => {
    fails['upsert podium_order_items'] = 1;
    await expect(save({ p2: 2 }, { submit: true })).rejects.toMatchObject({ code: '57014' });
    expect(cart()).toEqual({ p1: 3 });
    expect(mem.tables.podium_orders[0]).toMatchObject({ submitted_at: SENT, updated_at: SENT });
  });
  it('removing what left is tried twice; failing twice is an error and the order is not marked sent', async () => {
    fails['delete podium_order_items'] = 1;
    expect((await save({ p2: 2 })).items).toEqual({ p2: 2 });
    fails['delete podium_order_items'] = 2;
    mem.tables.podium_orders[0].submitted_at = null;
    await expect(save({ p1: 1 }, { submit: true })).rejects.toMatchObject({ code: '57014' });
    expect(mem.tables.podium_orders[0].submitted_at).toBeNull();
    expect((await save({ p1: 1 }, { submit: true })).items).toEqual({ p1: 1 });
  });
  it('an emptied cart is saved empty', async () => {
    expect((await save({})).items).toEqual({});
    expect(cart()).toEqual({});
  });
  it('a first order whose items were not written does not stay behind empty', async () => {
    mem.tables.podium_orders.length = 0;
    fails['upsert podium_order_items'] = 1;
    await expect(save({ p2: 2 }, { submit: true })).rejects.toMatchObject({ code: '57014' });
    expect(mem.tables.podium_orders).toHaveLength(0);
    const o = await save({ p2: 2 }, { submit: true });
    expect(o).toMatchObject({ items: { p2: 2 }, submittedAt: expect.any(String) });
  });
});
