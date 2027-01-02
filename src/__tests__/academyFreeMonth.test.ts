import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { buildPaymentBoard, type PaymentRecord } from '@/lib/academy/payments';
import { buildFinance, REMINDABLE } from '@/lib/finance/summary';
import { unpaidRows } from '@/lib/finance/unpaid';

/** A free month (migration 474, switch `native_mgmt_payment_month`): one month that is neither owed nor collected. */

const h = vi.hoisted(() => ({
  on: true, role: 'admin' as string, kindMissing: false,
  tables: {} as Record<string, Record<string, unknown>[]>,
}));
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'boss', role: h.role, isSuperUser: false } }),
}));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async (k: string) => k === 'native_mgmt_payment_month' && h.on }));
const noKind = { code: 'PGRST204', message: "Could not find the 'kind' column of 'academy_payments'" };
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      const tests: Array<(r: Record<string, unknown>) => boolean> = [];
      let one = false, del = false, error: unknown = null;
      const q = {
        select(cols?: string) { if (h.kindMissing && cols?.includes('kind')) error = noKind; return q; },
        eq(c: string, v: unknown) { tests.push((r) => r[c] === v); return q; },
        in(c: string, v: unknown[]) { tests.push((r) => v.includes(r[c])); return q; },
        gte(c: string, v: string) { tests.push((r) => String(r[c] ?? '') >= v); return q; },
        maybeSingle() { one = true; return q; },
        delete() { del = true; return q; },
        upsert(row: Record<string, unknown>) {
          if (h.kindMissing && 'kind' in row) { error = noKind; return q; }
          const all = (h.tables[table] ??= []);
          const at = all.findIndex((r) => r.athlete_id === row.athlete_id && r.period === row.period);
          if (at >= 0) all[at] = { ...all[at], ...row }; else all.push(row);
          return q;
        },
        then(ok: (v: unknown) => unknown) {
          const all = h.tables[table] ?? [];
          if (del && !error) h.tables[table] = all.filter((r) => !tests.every((t) => t(r)));
          const rows = all.filter((r) => tests.every((t) => t(r)));
          return Promise.resolve(ok({ data: error ? null : one ? rows[0] ?? null : rows, error }));
        },
      };
      return q;
    },
  }),
}));
import { GET, POST } from '@/app/api/academy/payments/route';

const P = '2027-01-01';
const post = (action: string, period = P) => POST(new Request('http://x/api/academy/payments', { method: 'POST', body: JSON.stringify({ athleteId: 'a1', action, period }) }));
const row = async (period = P) => (await (await GET(new Request(`http://x/api/academy/payments?period=${period}`))).json()).board;

beforeEach(() => {
  h.on = true; h.role = 'admin'; h.kindMissing = false;
  h.tables = {
    athletes: [{ id: 'a1', name: 'Dor Alon', is_academy: true, coach_id: COACH_ID, academy_joined_on: '2026-02-01' }],
    academy_billing: [{ athlete_id: 'a1', status: 'active', monthly_amount_ils: 800 }],
  };
});

describe('marking a free month', () => {
  it('is that month only: nothing collected, nothing expected, nobody to chase', async () => {
    expect((await post('mark_free')).status).toBe(200);
    const jan = await row();
    expect(jan.rows[0]).toMatchObject({ state: 'free', paidAmountIls: null, needsAttention: false, coachedForFree: false });
    expect(jan.kpi).toMatchObject({ collectedIls: 0, expectedIls: 0, unpaid: 0 });
    expect(jan.paid).toEqual([]);
    expect((await row('2027-02-01')).rows[0].state).toBe('unpaid');
  });

  it('a month is paid or free, never both, and "not paid" clears either', async () => {
    await post('mark_paid');
    await post('mark_free');
    expect(h.tables.academy_payments).toHaveLength(1);
    expect(h.tables.academy_payments[0]).toMatchObject({ kind: 'free', amount_ils: null });
    await post('mark_paid');
    expect((await row()).rows[0]).toMatchObject({ state: 'paid', paidAmountIls: 800 });
    await post('mark_free');
    await post('unmark_paid');
    expect((await row()).rows[0].state).toBe('unpaid');
  });

  it('is refused with the switch off, and to a coach', async () => {
    h.on = false;
    expect((await post('mark_free')).status).toBe(404);
    h.on = true; h.role = 'coach';
    expect((await post('mark_free')).status).toBe(403);
    expect(h.tables.academy_payments ?? []).toEqual([]);
  });

  it('before migration 474 a free month is not saved as a paid one, and paying still works', async () => {
    h.kindMissing = true;
    expect((await post('mark_free')).status).toBe(503);
    expect(h.tables.academy_payments ?? []).toEqual([]);
    expect((await post('mark_paid')).status).toBe(200);
    expect((await row()).rows[0].state).toBe('paid');
  });
});

describe('the money screens', () => {
  it('a free month is not in the money, the list of who owes or the reminders', () => {
    const free: PaymentRecord = { athleteId: 'a1', period: P, amountIls: null, source: 'manual', kind: 'free' };
    const board = buildPaymentBoard({
      trainees: [{ athleteId: 'a1', name: 'D', bandNumber: null, coachId: null, coachName: null, academySince: null,
        billing: { athleteId: 'a1', status: 'failed', monthlyAmountIls: 800, linkSentAt: null, activatedAt: null, failedAt: P, cancelledAt: null, note: null } }],
      payments: [free], period: P, today: P,
    });
    const input = { month: '2027-01', now: new Date('2027-01-10T10:00:00Z'), board, academyByMonth: [], storeOrders: [], podiumOrders: [] };
    expect(buildFinance(input)).toMatchObject({ collectedIls: 0, expectedIls: 0, todoCount: 0 });
    expect(unpaidRows(input)).toEqual([]);
    expect(REMINDABLE.has('free')).toBe(false);
  });
});
