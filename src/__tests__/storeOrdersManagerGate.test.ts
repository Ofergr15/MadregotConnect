// Owner 15.12 — EXPOSURE CHANGE (narrowing): GET /api/admin/store/orders and PATCH
// /api/admin/store/orders/[id] are admin + super user only, the same gate as /api/admin/finance
// and /api/academy/payments. A coach (staff) gets 403 and nothing is read or written.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

type Caller = { athleteId: string | null; role: string; isSuperUser: boolean; isStaff: boolean };
let auth: { denied: Response | null; caller: Caller };
const as = (caller: Caller) => { auth = { denied: null, caller }; };
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => auth }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const list = await import('@/app/api/admin/store/orders/route');
const one = await import('@/app/api/admin/store/orders/[id]/route');
const ctx = { params: Promise.resolve({ id: 'o1' }) };
const get = () => list.GET(new Request('http://x/api/admin/store/orders'));
const patch = (status = 'paid') =>
  one.PATCH(new Request('http://x/api/admin/store/orders/o1', { method: 'PATCH', body: JSON.stringify({ status }) }), ctx);

const ADMIN: Caller = { athleteId: 'adm', role: 'admin', isSuperUser: false, isStaff: true };
const SUPER: Caller = { athleteId: 'sup', role: 'runner', isSuperUser: true, isStaff: false };
const COACH: Caller = { athleteId: 'coa', role: 'coach', isSuperUser: false, isStaff: true };
const ACADEMY_COACH: Caller = { athleteId: 'aco', role: 'academy_coach', isSuperUser: false, isStaff: true };
const RUNNER: Caller = { athleteId: 'run', role: 'runner', isSuperUser: false, isStaff: false };

beforeEach(() => {
  db = createMemoryDb({
    schema: {
      store_orders: ['id', 'athlete_id', 'status', 'total', 'contact_phone', 'notes', 'created_at'],
      store_order_items: ['order_id', 'product_name_he', 'size', 'quantity', 'unit_price'],
      store_order_status_events: ['id', 'order_id', 'from_status', 'to_status', 'changed_by', 'changed_by_name', 'changed_at'],
      athletes: ['id', 'name', 'avatar_url'],
    },
  });
  db.tables.store_orders.push({ id: 'o1', athlete_id: 'run', status: 'pending_payment', total: 120, contact_phone: '050', notes: null, created_at: '2026-12-01T10:00:00Z' });
  db.tables.athletes.push({ id: 'run', name: 'Runner', avatar_url: null }, { id: 'adm', name: 'Admin', avatar_url: null }, { id: 'sup', name: 'Super', avatar_url: null });
  as(ADMIN);
});

describe('GET /api/admin/store/orders — admin + super user only', () => {
  it('401 without a session, as before', async () => {
    auth = { denied: new Response(null, { status: 401 }), caller: RUNNER };
    expect((await get()).status).toBe(401);
  });
  it.each([['coach', COACH], ['academy coach', ACADEMY_COACH], ['runner', RUNNER]])('403 for a %s', async (_n, c) => {
    as(c);
    const res = await get();
    expect(res.status).toBe(403);
    expect(JSON.stringify(await res.json())).not.toContain('050');
  });
  it.each([['admin', ADMIN], ['super user', SUPER]])('200 for a %s', async (_n, c) => {
    as(c);
    const res = await get();
    expect(res.status).toBe(200);
    const { orders } = await res.json();
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ id: 'o1', athleteName: 'Runner', contactPhone: '050' });
  });
});

describe('PATCH /api/admin/store/orders/[id] — admin + super user only', () => {
  it('401 without a session, as before', async () => {
    auth = { denied: new Response(null, { status: 401 }), caller: RUNNER };
    expect((await patch()).status).toBe(401);
    expect(db.tables.store_orders[0].status).toBe('pending_payment');
  });
  it.each([['coach', COACH], ['academy coach', ACADEMY_COACH], ['runner', RUNNER]])('403 for a %s, nothing written', async (_n, c) => {
    as(c);
    expect((await patch()).status).toBe(403);
    expect(db.tables.store_orders[0].status).toBe('pending_payment');
    expect(db.tables.store_order_status_events).toHaveLength(0);
  });
  it.each([['admin', ADMIN, 'Admin'], ['super user', SUPER, 'Super']])('200 for a %s, history names them', async (_n, c, name) => {
    as(c);
    expect((await patch()).status).toBe(200);
    expect(db.tables.store_orders[0].status).toBe('paid');
    expect(db.tables.store_order_status_events[0]).toMatchObject({ changed_by: c.athleteId, changed_by_name: name });
  });
});
