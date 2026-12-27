import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { failingReads, type ReadCall } from './helpers/failing-reads';
import { COACH_ID } from '@/lib/constants';
import { loadFinanceInput } from '@/lib/finance/load';
import { unpaidRows } from '@/lib/finance/unpaid';

/** lib/finance/load: a read that failed is an error, so a paid month is never on the list of who has not paid. */

const NOW = new Date('2026-11-24T10:00:00Z');
const ROUND = { id: 'r1', title: 'נובמבר', locks_at: '2026-11-20T10:00:00Z', opens_at: '2026-11-01T10:00:00Z' };

function makeDb(without: string[] = []) {
  const schema: Record<string, string[]> = {
    athletes: ['id', 'name', 'status', 'removed_at', 'coach_id', 'is_academy', 'academy_coach_id', 'academy_band_id', 'academy_joined_on'],
    academy_bands: ['id', 'band_number'],
    academy_billing: ['athlete_id', 'status', 'monthly_amount_ils', 'link_sent_at', 'activated_at', 'failed_at', 'cancelled_at', 'note'],
    academy_payments: ['athlete_id', 'period', 'amount_ils', 'source'],
    store_orders: ['id', 'athlete_id', 'status', 'total', 'created_at'],
    podium_rounds: Object.keys(ROUND),
    podium_products: ['id', 'sort'],
    podium_orders: ['id', 'round_id'],
  };
  for (const t of without) delete schema[t];
  const db = createMemoryDb({ schema });
  db.tables.athletes.push({ id: 'a1', name: 'דנה', coach_id: COACH_ID, is_academy: true });
  db.tables.academy_billing?.push({ athlete_id: 'a1', status: 'active', monthly_amount_ils: 600 });
  db.tables.academy_payments?.push({ athlete_id: 'a1', period: '2026-11-01', amount_ils: 600, source: 'manual' });
  return db;
}
const load = (fails: (table: string, calls: ReadCall[]) => boolean, opts?: { podium?: boolean }, db = makeDb()) =>
  loadFinanceInput(failingReads(db.client, fails), '2026-11', NOW, opts);

afterEach(() => { vi.restoreAllMocks(); });

describe('loadFinanceInput', () => {
  it('everything read: the one who paid is not on the unpaid list', async () => {
    expect(unpaidRows(await load(() => false))).toEqual([]);
  });

  it.each(['academy_billing', 'academy_payments', 'athletes', 'store_orders', 'podium_rounds'])('%s not read: an error', async (table) => {
    await expect(load((t) => t === table)).rejects.toMatchObject({ code: '57014' });
  });

  it('podium orders not read: an error', async () => {
    const db = makeDb();
    db.tables.podium_rounds.push(ROUND);
    await expect(load((t) => t === 'podium_orders', undefined, db)).rejects.toMatchObject({ code: '57014' });
  });

  it('the unpaid list has no podium in it, so the podium cannot fail it', async () => {
    expect(unpaidRows(await load((t) => t.startsWith('podium_'), { podium: false }))).toEqual([]);
  });

  it('tables that do not exist yet still only drop their stream', async () => {
    const input = await load(() => false, undefined, makeDb(['academy_billing', 'podium_rounds']));
    expect(input.board).toBeNull();
    expect(input.podiumOrders).toEqual([]);
  });

  it('names not read: the orders stay, without them', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const db = makeDb();
    db.tables.store_orders.push({ id: 's1', athlete_id: 'a1', status: 'pending_payment', total: 120, created_at: '2026-11-20T10:00:00Z' });
    const input = await load((t, calls) => t === 'athletes' && calls.some(([m]) => m === 'in'), undefined, db);
    expect(input.storeOrders).toEqual([expect.objectContaining({ id: 's1', name: '', total: 120 })]);
  });
});
