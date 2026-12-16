import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAILED_STATUSES, isOrderStatus, orderRef, orderStatusEmail } from '@/lib/store/order-status-email';

// Task 307: store order status mails as DRY-RUN previews only. Built, shown to staff, never sent.

const h = vi.hoisted(() => ({
  auth: { denied: null, caller: { athleteId: 'm1', role: 'admin', isSuperUser: false, isStaff: true } } as Record<string, unknown>,
  order: { id: '1a2b3c4d-0000-0000-0000-000000000000', athlete_id: 'ath', status: 'paid', total: 240 } as Record<string, unknown> | null,
  athlete: { name: 'דנה כהן', email: 'dana@example.com' } as Record<string, unknown> | null,
  items: [{ product_name_he: 'חולצת מועדון', size: 'M', color: 'כחול', quantity: 2, unit_price: 120 }],
  writes: [] as string[],
  send: vi.fn(),
}));

vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => h.auth }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      for (const k of ['select', 'eq']) q[k] = () => q;
      for (const k of ['update', 'insert', 'upsert', 'delete']) q[k] = () => { h.writes.push(`${k}:${table}`); return q; };
      q.maybeSingle = async () => ({ data: table === 'store_orders' ? h.order : h.athlete, error: null });
      q.then = (r: (v: unknown) => unknown) => r({ data: table === 'store_order_items' ? h.items : [], error: null });
      return q;
    },
  }),
}));
vi.mock('@/lib/email/send', () => ({ sendEmail: h.send }));

import { GET } from '@/app/api/admin/store/orders/[id]/email-preview/route';

const get = (q = '') => GET(new Request(`http://x/api/admin/store/orders/o/email-preview${q}`), { params: Promise.resolve({ id: 'o' }) });

beforeEach(() => {
  h.auth = { denied: null, caller: { athleteId: 'm1', role: 'admin', isSuperUser: false, isStaff: true } };
  h.order = { id: '1a2b3c4d-0000-0000-0000-000000000000', athlete_id: 'ath', status: 'paid', total: 240 };
  h.athlete = { name: 'דנה כהן', email: 'dana@example.com' };
  h.writes = [];
  h.send.mockReset();
});

describe('GET /api/admin/store/orders/:id/email-preview', () => {
  it('builds the mail for the asked status and sends / writes nothing', async () => {
    const res = await get('?status=fulfilled');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ dryRun: true, status: 'fulfilled', currentStatus: 'paid', wouldEmail: true, memberHasEmail: true });
    expect(body.subject).toBe('🛒 ההזמנה מוכנה · #1a2b3c');
    expect(body.html).toContain('חולצת מועדון (M · כחול)');
    expect(body.html).toContain('240 ₪');
    expect(body.html).toContain('היי דנה,');
    expect(JSON.stringify(body)).not.toContain('dana@example.com'); // the address never leaves
    expect(h.send).not.toHaveBeenCalled();
    expect(h.writes).toEqual([]);
  });
  it('defaults to the order’s current status', async () => {
    expect((await (await get()).json()).subject).toBe('🛒 התשלום על ההזמנה התקבל · #1a2b3c');
  });
  it('pending_payment: no mail', async () => {
    expect(await (await get('?status=pending_payment')).json()).toMatchObject({ wouldEmail: false, html: null, subject: null });
  });
  it('400 for an unknown status, 404 for an unknown order', async () => {
    expect((await get('?status=shipped')).status).toBe(400);
    h.order = null;
    expect((await get()).status).toBe(404);
  });
  it('admin + super user only: a coach gets 403, no session 401', async () => {
    h.auth = { denied: null, caller: { athleteId: 'c1', role: 'coach', isSuperUser: false, isStaff: true } };
    expect((await get()).status).toBe(403);
    h.auth = { denied: null, caller: { athleteId: 's1', role: 'runner', isSuperUser: true, isStaff: false } };
    expect((await get()).status).toBe(200);
    h.auth = { denied: new Response(null, { status: 401 }), caller: {} };
    expect((await get()).status).toBe(401);
  });
  it('no mailbox: missing or synthetic Strava address', async () => {
    h.athlete = { name: 'x', email: 'strava_123@strava.madregot.local' };
    expect((await (await get()).json()).memberHasEmail).toBe(false);
    h.athlete = null;
    const body = await (await get()).json();
    expect(body.memberHasEmail).toBe(false);
    expect(body.html).toContain('היי,');
  });
  it('the route imports no sender', () => {
    const src = readFileSync(fileURLToPath(new URL('../app/api/admin/store/orders/[id]/email-preview/route.ts', import.meta.url)), 'utf8');
    const imports = src.split('\n').filter((l) => l.startsWith('import ')).join('\n');
    expect(imports).not.toMatch(/sendEmail|email\/send|@\/lib\/email'/);
  });
});

describe('orderStatusEmail (pure)', () => {
  const base = { orderId: 'abcdef12-3456', name: 'יואב לוי', total: 99.5, items: [{ name: 'כוס <b>', quantity: 1, unitPrice: 99.5 }] };
  it('mails paid / fulfilled / cancelled only', () => {
    expect(MAILED_STATUSES).toEqual(['paid', 'fulfilled', 'cancelled']);
    for (const s of MAILED_STATUSES) expect(orderStatusEmail({ ...base, status: s })).not.toBeNull();
    expect(orderStatusEmail({ ...base, status: 'pending_payment' })).toBeNull();
  });
  it('escapes product names and keeps the ref short', () => {
    const m = orderStatusEmail({ ...base, status: 'cancelled' })!;
    expect(m.html).toContain('כוס &lt;b&gt;');
    expect(m.html).not.toContain('כוס <b>');
    expect(m.subject).toBe('🛒 ההזמנה בוטלה · #abcdef');
    expect(m.html).toContain('99.5 ₪');
  });
  it('helpers', () => {
    expect(orderRef('1a2b3c4d-ffff')).toBe('#1a2b3c');
    expect(isOrderStatus('paid')).toBe(true);
    expect(isOrderStatus('shipped')).toBe(false);
  });
});
