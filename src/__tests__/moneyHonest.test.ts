import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { setPushDryRun, type DryRunDevice } from '@/lib/push-dry-run';
import { monthKey, monthsEnding } from '@/lib/finance/summary';

// Money review 22.12: a failed read is named, never 0 · nothing is cached · one reminder a month even for two taps at
// once · marking paid is exact or refused · a past month says its expected sums are not known. Synthetic data only.

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r) }));

type Builder = PromiseLike<{ data: unknown; error: unknown }>;
let mem: ReturnType<typeof createMemoryDb>;
/** `table` or `table:op` → its next answers fail. */
let failing: Set<string>;
const boom = { code: '57014', message: 'canceling statement due to statement timeout' };

/** The memory db, with chosen reads and writes answering a real (not "missing table") error. */
function client() {
  return {
    from(table: string) {
      const real = (mem.client as unknown as { from: (t: string) => Record<string, unknown> }).from(table);
      const wrap = (b: Record<string, unknown>, op: string): unknown => new Proxy(b, {
        get(t, k: string) {
          if (k === 'then' && (failing.has(table) || failing.has(`${table}:${op}`))) {
            return (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve({ data: null, error: boom }).then(ok, bad);
          }
          const v = t[k];
          if (typeof v !== 'function') return v;
          if (k === 'then') return (v as (...a: unknown[]) => unknown).bind(t);
          return (...a: unknown[]) => {
            const next = (v as (...x: unknown[]) => unknown).apply(t, a) as Record<string, unknown>;
            return wrap(next, ['insert', 'update', 'delete', 'upsert'].includes(k) ? k : op);
          };
        },
      });
      return wrap(real, 'select') as Builder;
    },
  };
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => client() }));
vi.mock('@/lib/push-deliveries', async (orig) => ({ ...(await orig<object>()), recordDeliveries: async () => undefined }));

const { GET: finance } = await import('@/app/api/admin/finance/route');
const { GET: unpaid } = await import('@/app/api/admin/finance/unpaid/route');
const { POST: remind } = await import('@/app/api/admin/finance/remind/route');
const { GET: board, POST: pay } = await import('@/app/api/academy/payments/route');

const ME = '00000000-0000-4000-8000-0000000000a1';
const month = monthKey(new Date());
const lastMonth = monthsEnding(month, 2)[0];
const get = (f: (r: Request) => Promise<Response>, q = '') => f(new Request(`http://x/api?${q}`));
const post = (f: (r: Request) => Promise<Response>, b: unknown) => f(new Request('http://x/api', { method: 'POST', body: JSON.stringify(b) }));
let pushed: DryRunDevice[];

beforeEach(() => {
  resolveVerifiedCaller.mockReset();
  resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: null, role: 'admin', isSuperUser: true, isStaff: true } });
  failing = new Set();
  mem = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'coach_id', 'is_academy', 'academy_coach_id', 'academy_band_id', 'academy_joined_on', 'notification_prefs',
        'group_id', 'role', 'last_seen_at', 'notifications_seen_at', 'created_at'],
      academy_bands: ['id', 'band_number'],
      academy_billing: ['athlete_id', 'status', 'monthly_amount_ils', 'link_sent_at', 'activated_at', 'failed_at', 'cancelled_at', 'note'],
      academy_payments: ['athlete_id', 'period', 'amount_ils', 'source', 'marked_at', 'marked_by', 'note'],
      academy_coach_pay: ['coach_id', 'per_trainee_ils', 'monthly_flat_ils', 'active'],
      store_orders: ['id', 'athlete_id', 'status', 'total', 'created_at'],
      podium_rounds: ['id', 'title', 'budget', 'opens_at', 'locks_at'],
      podium_products: ['id', 'name', 'price', 'sort'],
      podium_orders: ['id', 'round_id', 'athlete_id', 'label', 'submitted_at', 'approval', 'budget', 'updated_at', 'podium_order_items'],
      push_subscriptions: ['id', 'athlete_id', 'endpoint', 'p256dh', 'auth', 'user_agent', 'created_at', 'last_success_at', 'apns_token'],
      scheduled_notifications: ['id', 'kind', 'title_he', 'body_he', 'url', 'audience_type', 'audience_id', 'actor_athlete_id', 'schedule_type',
        'status', 'last_sent_at', 'sent_count'],
    },
    unique: { academy_payments: [['athlete_id', 'period']], scheduled_notifications: [['id']] },
  });
  mem.tables.athletes.push({ id: ME, name: 'נועה כהן', coach_id: COACH_ID, is_academy: true, academy_joined_on: '2026-02-01',
    notification_prefs: { quietHours: { enabled: false, from: '22:00', to: '07:00' } } });   // the hour the test runs at must not matter
  mem.tables.academy_billing.push({ athlete_id: ME, status: 'failed', monthly_amount_ils: 600, failed_at: '2026-11-01T00:00:00Z' });
  mem.tables.push_subscriptions.push({ id: 's1', athlete_id: ME, endpoint: 'https://push.example/s1', p256dh: 'p', auth: 'a' });
  pushed = [];
  setPushDryRun((d) => { pushed.push(d); return { ok: true }; });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => { setPushDryRun(null); vi.restoreAllMocks(); });

describe('S1: what was not read is named', () => {
  it('everything read → unread is empty', async () => {
    const j = await (await get(finance)).json();
    expect(j.unread).toEqual([]);
  });

  it.each([
    ['academy_billing', 'billing'], ['academy_payments', 'payments'], ['store_orders', 'store'], ['podium_rounds', 'podium'],
  ])('%s fails → "%s", still 200, and never "all closed"', async (table, source) => {
    failing.add(table);
    const res = await get(finance);
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.unread).toEqual([source]);
    expect(j.allClosed).toBe(false);
  });

  it('the roster (and the names, the same table) fails → named, not an academy of nobody', async () => {
    mem.tables.store_orders.push({ id: 'o1', athlete_id: ME, status: 'paid', total: 50, created_at: new Date().toISOString() });
    failing.add('athletes');
    const j = await (await get(finance)).json();
    expect(j.unread.sort()).toEqual(['names', 'roster']);
  });

  it.each(['podium_products', 'podium_orders'])('%s fails inside a round → podium', async (table) => {
    mem.tables.podium_rounds.push({ id: 'r1', title: 'סבב', budget: 100, opens_at: `${month}-01T00:00:00Z`, locks_at: `${month}-10T00:00:00Z` });
    failing.add(table);
    expect((await (await get(finance)).json()).unread).toEqual(['podium']);
  });

  it('a table that is not there yet is not a failed read', async () => {
    mem = createMemoryDb({ schema: { athletes: ['id', 'name', 'coach_id', 'is_academy'] } });
    const j = await (await get(finance)).json();
    expect(j.unread).toEqual([]);
    expect(j.streams.academy.tableMissing).toBe(true);
  });

  it('the unpaid list names it too, and the file is refused rather than wrong', async () => {
    failing.add('academy_payments');
    expect((await (await get(unpaid)).json()).unread).toEqual(['payments']);
    const file = await get(unpaid, 'format=csv');
    expect(file.status).toBe(503);
    expect((await file.json()).code).toBe('unread');
  });

  it('the payments board is an error, not a board of nobody, and a reminder says unavailable', async () => {
    failing.add('athletes');
    expect((await get(board)).status).toBe(500);
    expect((await post(remind, { athleteId: ME })).status).toBe(503);
    failing = new Set(['academy_billing']);
    expect((await get(board)).status).toBe(500);
    expect(pushed).toEqual([]);
  });
});

describe('S2: no money answer is kept', () => {
  it('no-store on every one', async () => {
    const all = [
      await get(finance), await get(unpaid), await get(unpaid, 'format=csv'), await get(board),
      await post(remind, { athleteId: ME }), await post(pay, { action: 'mark_paid', athleteId: ME }),
    ];
    expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    for (const r of all) expect(r.headers.get('Cache-Control')).toContain('no-store');
  });
});

describe('S3: one reminder a month', () => {
  it('two at once: one push, one inbox row, and the other is told so', async () => {
    const both = await Promise.all([post(remind, { athleteId: ME }), post(remind, { athleteId: ME })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await both.find((r) => r.status === 409)!.json()).error).toBe('already reminded this month');
    expect(pushed).toHaveLength(1);
    expect(mem.tables.scheduled_notifications).toHaveLength(1);
    expect(mem.tables.scheduled_notifications[0]).toMatchObject({ kind: 'payment_reminder', audience_id: ME, status: 'sent', sent_count: 1 });
  });

  it('the row is saved before the push goes out, and not yet as sent', async () => {
    let atPush: unknown[] = [];
    setPushDryRun(() => { atPush = mem.tables.scheduled_notifications.map((r) => r.status); return { ok: true }; });
    const j = await (await post(remind, { athleteId: ME })).json();
    expect(atPush).toEqual(['draft']);
    expect(j).toMatchObject({ ok: true, delivered: 1, reached: true });
  });

  it('a claim that can not be saved sends nothing', async () => {
    failing.add('scheduled_notifications:insert');
    expect((await post(remind, { athleteId: ME })).status).toBe(503);
    expect(pushed).toEqual([]);
  });

  it('a row that could not be finished still blocks the second one', async () => {
    failing.add('scheduled_notifications:update');
    expect((await post(remind, { athleteId: ME })).status).toBe(200);
    failing.clear();
    expect((await post(remind, { athleteId: ME })).status).toBe(409);
    expect(pushed).toHaveLength(1);
  });

  it('a send that broke lets the claim go, so it can be tried again', async () => {
    setPushDryRun(() => { throw new Error('push broke'); });
    const res = await post(remind, { athleteId: ME });
    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe('send_failed');
    expect(mem.tables.scheduled_notifications).toEqual([]);
    setPushDryRun((d) => { pushed.push(d); return { ok: true }; });
    expect((await post(remind, { athleteId: ME })).status).toBe(200);
    expect(pushed).toHaveLength(1);
  });

  it('quiet hours: the phone stays quiet, and the answer says nobody was reached', async () => {
    mem.tables.athletes[0].notification_prefs = { quietHours: { enabled: true, from: '00:00', to: '23:59' } };
    expect(await (await post(remind, { athleteId: ME })).json()).toMatchObject({ delivered: 0, reached: false });
  });

  it('nobody reached is said', async () => {
    mem.tables.push_subscriptions.length = 0;
    const j = await (await post(remind, { athleteId: ME })).json();
    expect(j).toMatchObject({ ok: true, delivered: 0, reached: false });
    expect(mem.tables.scheduled_notifications[0]).toMatchObject({ status: 'sent', sent_count: 0 });
  });

  it('every other notification still sends first and saves after', async () => {
    const { notifyAthlete } = await import('@/lib/push');
    let before = -1;
    setPushDryRun(() => { before = mem.tables.scheduled_notifications.length; return { ok: true }; });
    const r = await notifyAthlete({ athleteId: ME, kind: 'badge', url: '/x', title: 't', body: 'b' });
    expect(before).toBe(0);
    expect(r).toEqual({ subscriptions: 1, delivered: 1 });
    expect(mem.tables.scheduled_notifications).toMatchObject([{ kind: 'badge', status: 'sent', sent_count: 1 }]);
  });
});

describe('S4: marking paid is exact or refused', () => {
  const mark = (extra: object = {}) => post(pay, { action: 'mark_paid', athleteId: ME, period: `${month}-01`, ...extra });
  const rows = () => mem.tables.academy_payments;

  it('the fee that was seen is the fee that is saved', async () => {
    const res = await mark({ expectedAmountIls: 600 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, amountIls: 600 });
    expect(rows()).toMatchObject([{ athlete_id: ME, amount_ils: 600, source: 'manual' }]);
  });

  it('another fee now → 409 with it, nothing saved', async () => {
    const res = await mark({ expectedAmountIls: 500 });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'fee_changed', feeIls: 600 });
    expect((await mark({ expectedAmountIls: null })).status).toBe(409);
    expect(rows()).toEqual([]);
  });

  it('a fee that can not be read → 409; not an amount → 400; nothing saved', async () => {
    expect((await mark({ expectedAmountIls: 'לא' })).status).toBe(400);
    failing.add('academy_billing');
    const res = await mark({ expectedAmountIls: 600 });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('fee_unknown');
    expect(rows()).toEqual([]);
  });

  it('no fee then and no fee now is a match', async () => {
    mem.tables.academy_billing[0].monthly_amount_ils = null;
    expect((await mark({ expectedAmountIls: null })).status).toBe(200);
    expect(rows()[0].amount_ils).toBeNull();
  });

  it('an existing payment is never written over', async () => {
    rows().push({ athlete_id: ME, period: `${month}-01`, amount_ils: 450, source: 'go_email', note: 'במזומן' });
    const res = await mark({ expectedAmountIls: 600 });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'already_paid', amountIls: 450 });
    expect(rows()).toMatchObject([{ amount_ils: 450, source: 'go_email', note: 'במזומן' }]);
  });

  it('an old client, without the field, is as it was', async () => {
    rows().push({ athlete_id: ME, period: `${month}-01`, amount_ils: 450, source: 'manual' });
    expect((await mark()).status).toBe(200);
    expect(rows()).toMatchObject([{ amount_ils: 600 }]);
  });
});

describe('S5: what was expected in a month that is over is not known', () => {
  it('this month is known, a past one is not; the numbers stay for old apps', async () => {
    const now = await (await get(finance, `month=${month}`)).json();
    expect(now.expectedKnown).toBe(true);
    const past = await (await get(finance, `month=${lastMonth}`)).json();
    expect(past.expectedKnown).toBe(false);
    expect(typeof past.expectedIls).toBe('number');
    expect((await (await get(unpaid, `month=${lastMonth}`)).json()).expectedKnown).toBe(false);
  });
});
