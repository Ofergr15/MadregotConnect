// POST /api/store/orders (checkout) answered a malformed cart with a 500: a body that is
// not JSON, a cart line that is not an object, a product id that is not a uuid (Postgres
// refuses the cast) and a phone that is not a string all reached code that threw.
import { describe, expect, it, vi } from 'vitest';

const PRODUCT = '7d3f1c2a-1b2c-4d5e-8f90-a1b2c3d4e5f6';
const inserted: string[] = [];
function q(table: string) {
  let inIds: string[] = [];
  const b: Record<string, unknown> = {};
  for (const k of ['select', 'eq', 'order', 'delete']) b[k] = () => b;
  b.in = (_k: string, v: string[]) => { inIds = v; return b; };
  b.insert = () => { inserted.push(table); return b; };
  b.single = async () => ({ data: { id: 'o1', created_at: '2026-11-30T10:00:00Z' }, error: null });
  b.maybeSingle = async () => ({ data: { name: 'A' }, error: null });
  b.then = (res: (v: unknown) => void) => {
    if (table === 'store_products') {
      // What Postgres does with a non-uuid in `id IN (...)`: 22P02, a failed read.
      if (inIds.some((id) => typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id))) return res({ data: null, error: { code: '22P02', message: 'invalid input syntax for type uuid' } });
      return res({ data: [{ id: PRODUCT, name_he: 'חולצה', name_en: 'Shirt', price: 100, active: true }], error: null });
    }
    return res({ data: null, error: null });
  };
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => q(t) }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireCallerForAthlete: async () => ({ denied: null }) }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async () => undefined }));

const post = async (body: string) => {
  const { POST } = await import('@/app/api/store/orders/route');
  return POST(new Request('http://x/api/store/orders', { method: 'POST', body }));
};

describe('POST /api/store/orders — malformed carts', () => {
  it.each([
    ['not JSON', '{oops'],
    ['a null cart line', JSON.stringify({ athleteId: 'a1', items: [null] })],
    ['a product id that is not a uuid', JSON.stringify({ athleteId: 'a1', items: [{ productId: 'abc', quantity: 1 }] })],
    ['a numeric product id', JSON.stringify({ athleteId: 'a1', items: [{ productId: 5, quantity: 1 }] })],
    ['a phone that is a number', JSON.stringify({ athleteId: 'a1', items: [{ productId: PRODUCT, quantity: 1 }], contactPhone: 501234567 })],
  ])('%s is a 400, not a 500', async (_name, body) => {
    expect((await post(body)).status).toBe(400);
  });

  it('a good cart still places the order', async () => {
    const res = await post(JSON.stringify({ athleteId: 'a1', items: [{ productId: PRODUCT, quantity: 2 }], contactPhone: ' 050-1234567 ' }));
    expect(res.status).toBe(200);
    expect((await res.json()).total).toBe(200);
  });
});
