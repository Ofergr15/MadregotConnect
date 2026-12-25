// The Podium order could not be read. That is an error, never "no order": a cart opened empty is saved whole over the
// real one. Nothing is written and nobody is told. Synthetic people; the push is a stub.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { podiumDb } from './helpers/podiumDb';

let mem: ReturnType<typeof podiumDb>;
/** Which reads of podium_orders fail, by their number (1 = the first). */
let failing: (n: number) => boolean = () => false;
let failWith = { code: '57014', message: 'timeout' };
let reads = 0;
let writes: string[] = [];
const failed = () => {
  const b: Record<string, unknown> = {};
  for (const m of ['eq', 'order', 'limit', 'maybeSingle', 'single']) b[m] = () => b;
  b.then = (ok: (v: unknown) => unknown) => ok({ data: null, error: failWith });
  return b;
};
const client = {
  from(table: string) {
    const q = (mem.client as unknown as { from: (t: string) => Record<string, (...a: unknown[]) => unknown> }).from(table);
    for (const op of ['insert', 'update', 'delete', 'upsert']) {
      const was = q[op].bind(q);
      q[op] = (...a) => { writes.push(`${op} ${table}`); return was(...a); };
    }
    if (table === 'podium_orders') {
      const select = q.select.bind(q);
      q.select = (...a) => (String(a[0]).includes('podium_order_items(') && failing(++reads) ? failed() : select(...a));
    }
    return q;
  },
};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => client }));
const who = { athleteId: 'a1', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: false, isCoreRunner: true };
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: who }), requireStaffCaller: async () => ({ denied: null, caller: who }),
}));
vi.mock('@/lib/access/grants', async (orig) => ({ ...(await orig<object>()), readGrants: async () => ({}) }));
const told = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/podium/notify', async (orig) => ({ ...(await orig<object>()), tellRunner: told, tellDelivered: told }));

const member = () => import('@/app/api/podium/route');
const get = async () => (await member()).GET(new Request('http://x/api/podium'));
const put = async (b: object) => (await member()).PUT(new Request('http://x/api/podium', { method: 'PUT', body: JSON.stringify(b) }));
const patch = async (b: object) => (await import('@/app/api/admin/podium/orders/[id]/route'))
  .PATCH(new Request('http://x', { method: 'PATCH', body: JSON.stringify(b) }), { params: Promise.resolve({ id: 'o1' }) });
const cart = () => Object.fromEntries(mem.tables.podium_order_items.filter((i) => i.order_id === 'o1').map((i) => [i.product_id, i.quantity]));

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  told.mockClear(); failing = () => false; failWith = { code: '57014', message: 'timeout' };
  mem = podiumDb();
  mem.round({ audience: 'all', opens_at: new Date(Date.now() - 864e5).toISOString(), locks_at: new Date(Date.now() + 864e5).toISOString() });
  mem.tables.athletes.push({ id: 'a1', name: 'Dana', status: 'active', role: 'admin' });
  mem.tables.podium_orders.push({ id: 'o1', round_id: 'r1', athlete_id: 'a1', submitted_at: '2026-11-02T00:00:00Z', approval: 'none', updated_at: '2026-11-02T00:00:00Z' });
  mem.tables.podium_order_items.push({ order_id: 'o1', product_id: 'p1', quantity: 3 }, { order_id: 'o1', product_id: 'p2', quantity: 1 });
  reads = 0; writes = [];
});

describe('a cart that started from an older order', () => {
  const WAS = '2026-11-02T00:00:00Z';
  it('the order changed since: 409 with the saved one, nothing written, nobody told', async () => {
    mem.tables.podium_orders[0].updated_at = '2026-11-02T00:00:05Z';
    for (const basedOn of [WAS, null]) {
      const res = await put({ items: { p2: 5 }, submit: true, basedOn });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ error: 'changed', message: expect.any(String), order: { id: 'o1', items: { p1: 3, p2: 1 }, updatedAt: '2026-11-02T00:00:05Z' } });
    }
    expect([writes, cart(), told.mock.calls.length]).toEqual([[], { p1: 3, p2: 1 }, 0]);
  });
  it('not changed, however the time is written: saved', async () => {
    expect((await put({ items: { p2: 5 }, basedOn: '2026-11-02T00:00:00.000+00:00' })).status).toBe(200);
    expect(cart()).toEqual({ p2: 5 });
  });
  it('a page that does not send it saves as before', async () => {
    mem.tables.podium_orders[0].updated_at = '2026-11-02T00:00:05Z';
    expect((await put({ items: { p2: 5 } })).status).toBe(200);
    expect(cart()).toEqual({ p2: 5 });
  });
  it('there was no order and there is none: the first is saved', async () => {
    mem.tables.podium_orders.length = 0; mem.tables.podium_order_items.length = 0;
    expect((await put({ items: { p2: 5 }, basedOn: null })).status).toBe(200);
  });
});

describe('the member', () => {
  it('not read: an error with words, not an empty cart', async () => {
    failing = (n) => n === 1;
    const res = await get();
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toMatchObject({ error: 'not read', message: expect.any(String) });
    expect(body).not.toHaveProperty('order');
  });
  it('no tables yet is answered as before', async () => {
    failing = () => true; failWith = { code: '42P01', message: 'relation does not exist' };
    const res = await get();
    expect([res.status, await res.json()]).toEqual([200, { round: null, staff: true, error: 'not set up' }]);
  });
  it('a save whose order was not read writes nothing', async () => {
    failing = (n) => n === 1;
    expect((await put({ items: { p1: 1 } })).status).toBe(503);
    expect(writes).toEqual([]);
    expect(cart()).toEqual({ p1: 3, p2: 1 });
  });
  it('nor when it was read once and not the second time, before the write', async () => {
    failing = (n) => n === 2;
    await expect(put({ items: { p1: 1 } })).rejects.toMatchObject({ code: '57014' });
    expect(writes).toEqual([]);
    expect(cart()).toEqual({ p1: 3, p2: 1 });
  });
  it('written, and only the read back failed: it is saved, and said as it was written', async () => {
    failing = (n) => n === 3;
    const res = await put({ items: { p1: 2 } });
    expect(res.status).toBe(200);
    expect((await res.json()).order).toMatchObject({ id: 'o1', items: { p1: 2 }, submittedAt: '2026-11-02T00:00:00Z' });
    expect(cart()).toEqual({ p1: 2 });
  });
  it('read: the cart, and a save, as before', async () => {
    expect((await (await get()).json()).order).toMatchObject({ id: 'o1', items: { p1: 3, p2: 1 } });
    expect((await (await put({ items: { p2: 4 } })).json()).order.items).toEqual({ p2: 4 });
  });
});

describe('the club', () => {
  it('an order that was not read is an error, not "no order", and nothing changes', async () => {
    failing = (n) => n === 1;
    expect((await patch({ items: { p1: 1 } })).status).toBe(503);
    const { POST } = await import('@/app/api/admin/podium/route');
    reads = 0;
    expect((await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ action: 'groupUpdate', orderId: 'o1', label: 'x' }) }))).status).toBe(503);
    expect(writes).toEqual([]);
    expect(told).not.toHaveBeenCalled();
  });
  it('a group order that was added is answered as added when only the read back failed', async () => {
    failing = (n) => n === 1;
    const { createGroupOrder, toRound } = await import('@/lib/podium/server');
    const o = await createGroupOrder(client as never, toRound(mem.tables.podium_rounds[0]), ' Extras ', 300, 'a1');
    expect(o).toMatchObject({ roundId: 'r1', athleteId: null, label: 'Extras', budget: 300, items: {} });
    expect(mem.tables.podium_orders).toHaveLength(2);
  });
});
