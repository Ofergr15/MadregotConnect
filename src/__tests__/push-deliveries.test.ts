import { describe, expect, it } from 'vitest';
import {
  CONFIRM_MS, IMPORTANT_KINDS, SELF_KIND,
  groupByPush, readDeliveries, shownRate, silentPeople, stateOf, tally,
  type DeliveryRow, type Tally,
} from '@/lib/push-deliveries';

/**
 * Edge cases of lib/push-deliveries, and its paged read. The basic states and the
 * dead-phone rule are in pushDeliveries.test.ts. Synthetic rows only.
 */
const NOW = Date.parse('2026-12-18T10:00:00.000Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const OLD = ago(60 * 60_000);
const SHOWN = ago(59 * 60_000);

let seq = 0;
const row = (o: Partial<DeliveryRow> = {}): DeliveryRow => ({
  id: `row-${++seq}`, nid: 'push-1', athlete_id: 'runner-1', subscription_id: 'sub-1', kind: 'plan', title: 'Test push',
  sent_at: OLD, accepted: true, error: null, shown_at: null, ...o,
});
const counts = (o: Partial<Tally> = {}): Tally => ({ sent: 0, accepted: 0, shown: 0, notShown: 0, waiting: 0, noDevice: 0, muted: 0, ...o });

describe('constants', () => {
  it('the health check never counts itself as an important push', () => {
    expect(IMPORTANT_KINDS).not.toContain(SELF_KIND);
  });
});

describe('stateOf', () => {
  it('waits until exactly CONFIRM_MS, then is not shown', () => {
    expect(stateOf(row({ sent_at: ago(CONFIRM_MS - 1) }), NOW)).toBe('waiting');
    expect(stateOf(row({ sent_at: ago(CONFIRM_MS) }), NOW)).toBe('not_shown');
  });

  it('a push dropped on purpose is muted, never refused', () => {
    for (const error of ['muted', 'maintenance', 'quiet', 'dry-run:410']) {
      expect(stateOf(row({ accepted: false, error }), NOW), error).toBe('muted');
    }
    // A dry run that "accepted" is not a push the phone failed to show.
    expect(stateOf(row({ accepted: true, error: 'dry-run' }), NOW)).toBe('muted');
  });

  it('a push service refusal is refused at once, with or without a reason', () => {
    for (const error of ['410', 'apns:400 BadDeviceToken', null]) {
      expect(stateOf(row({ accepted: false, error, sent_at: ago(0) }), NOW), String(error)).toBe('refused');
    }
  });

  it('a confirmation from the phone outranks a recorded send error', () => {
    expect(stateOf(row({ accepted: false, error: 'timeout', shown_at: SHOWN }), NOW)).toBe('shown');
  });

  it('uses the current time by default', () => {
    expect(stateOf(row({ sent_at: new Date().toISOString() }))).toBe('waiting');
  });
});

describe('tally and shownRate', () => {
  it('nothing sent: zeros, and no rate', () => {
    expect(tally([], NOW)).toEqual(counts());
    expect(shownRate(counts())).toBeNull();
  });

  it('puts every state in its own count', () => {
    const t = tally([
      row({ shown_at: SHOWN }),
      row(),
      row({ sent_at: ago(1000) }),
      row({ accepted: false, error: '403' }),
      row({ accepted: false, error: 'no-device', subscription_id: null }),
      row({ accepted: false, error: 'quiet' }),
    ], NOW);
    expect(t).toEqual(counts({ sent: 4, accepted: 3, shown: 1, notShown: 1, waiting: 1, noDevice: 1, muted: 1 }));
    // shown / (shown + not shown + refused); the waiting one is not judged yet.
    expect(shownRate(t)).toBe(33);
  });

  it('only waiting, muted or device-less pushes: no rate rather than 0%', () => {
    const t = tally([row({ sent_at: ago(1000) }), row({ accepted: false, error: 'quiet' }), row({ accepted: false, error: 'no-device' })], NOW);
    expect(shownRate(t)).toBeNull();
  });

  it('all refused is 0%', () => {
    expect(shownRate(tally([row({ accepted: false, error: '403' })], NOW))).toBe(0);
  });

  it('a push that timed out but showed counts once, as taken and shown', () => {
    const t = tally([row({ accepted: false, error: 'timeout', shown_at: SHOWN })], NOW);
    expect(t).toEqual(counts({ sent: 1, accepted: 1, shown: 1 }));
    expect(shownRate(t)).toBe(100);
  });
});

describe('groupByPush', () => {
  it('no rows, no groups', () => {
    expect(groupByPush([], NOW)).toEqual([]);
  });

  it('newest push first, each dated by its earliest row', () => {
    const groups = groupByPush([
      row({ nid: 'older', sent_at: ago(50 * 60_000) }),
      row({ nid: 'newer', sent_at: ago(20 * 60_000) }),
      row({ nid: 'older', sent_at: ago(55 * 60_000) }),
    ], NOW);
    expect(groups.map((g) => [g.nid, g.sentAt])).toEqual([['newer', ago(20 * 60_000)], ['older', ago(55 * 60_000)]]);
  });

  it('two devices of one runner are one person and two sends', () => {
    const [g] = groupByPush([row({ shown_at: SHOWN }), row({ subscription_id: 'sub-2' })], NOW);
    expect(g.people).toBe(1);
    expect(g.tally).toEqual(counts({ sent: 2, accepted: 2, shown: 1, notShown: 1 }));
  });

  it('a missing title is an empty string and a missing kind stays null', () => {
    expect(groupByPush([row({ title: null, kind: null })], NOW)[0]).toMatchObject({ title: '', kind: null });
  });
});

describe('silentPeople', () => {
  const unshown = (n: number, o: Partial<DeliveryRow> = {}) => Array.from({ length: n }, () => row(o));

  it('needs three by default, or the minimum given', () => {
    expect(silentPeople(unshown(2), undefined, NOW)).toEqual([]);
    expect(silentPeople(unshown(3), undefined, NOW)).toEqual([{ athleteId: 'runner-1', unshown: 3 }]);
    expect(silentPeople(unshown(2), 2, NOW)).toEqual([{ athleteId: 'runner-1', unshown: 2 }]);
  });

  it('judges each runner separately', () => {
    const rows = [...unshown(3), ...unshown(3, { athlete_id: 'runner-2' }), row({ athlete_id: 'runner-2', shown_at: SHOWN })];
    expect(silentPeople(rows, 3, NOW)).toEqual([{ athleteId: 'runner-1', unshown: 3 }]);
  });

  it('ignores the health check itself, rows with no runner, and pushes that cannot be judged', () => {
    const rows = [
      ...unshown(3, { kind: SELF_KIND }),
      ...unshown(3, { athlete_id: null }),
      ...unshown(3, { sent_at: ago(1000) }),
      ...unshown(3, { accepted: false, error: '403' }),
      ...unshown(3, { accepted: false, error: 'quiet' }),
      ...unshown(3, { accepted: false, error: 'no-device' }),
    ];
    expect(silentPeople(rows, 1, NOW)).toEqual([]);
  });
});

describe('readDeliveries', () => {
  type Page = { data: DeliveryRow[] | null; error: { message: string } | null };
  function fakeDb(page: (from: number) => Page) {
    const calls = { table: [] as string[], since: [] as unknown[][], orders: [] as string[][], ranges: [] as number[][] };
    const db = {
      from(table: string) {
        calls.table.push(table);
        const orders: string[] = [];
        calls.orders.push(orders);
        const q = {
          select: () => q,
          gte: (...a: unknown[]) => { calls.since.push(a); return q; },
          order: (col: string) => { orders.push(col); return q; },
          range: async (from: number, to: number) => { calls.ranges.push([from, to]); return page(from); },
        };
        return q;
      },
    };
    return { db: db as unknown as Parameters<typeof readDeliveries>[0], calls };
  }
  const full = Array.from({ length: 1000 }, () => row());
  const failed: Page = { data: null, error: { message: 'boom' } };

  it('reads one short page since the given time', async () => {
    const rows = [row(), row()];
    const { db, calls } = fakeDb(() => ({ data: rows, error: null }));
    expect(await readDeliveries(db, OLD)).toEqual(rows);
    expect(calls.table).toEqual(['push_deliveries']);
    expect(calls.since).toEqual([['sent_at', OLD]]);
    expect(calls.ranges).toEqual([[0, 999]]);
  });

  it('keeps paging past the 1000-row cap', async () => {
    const last = row();
    const { db, calls } = fakeDb((from) => ({ data: from === 0 ? full : [last], error: null }));
    const out = await readDeliveries(db, OLD);
    expect(out).toHaveLength(1001);
    expect(out?.at(-1)).toBe(last);
    expect(calls.ranges).toEqual([[0, 999], [1000, 1999]]);
  });

  it('orders by id after sent_at: one push writes many rows with the same sent_at', async () => {
    const { db, calls } = fakeDb(() => ({ data: [], error: null }));
    await readDeliveries(db, OLD);
    expect(calls.orders).toEqual([['sent_at', 'id']]);
  });

  it('an empty table is [], a missing one is null', async () => {
    expect(await readDeliveries(fakeDb(() => ({ data: [], error: null })).db, OLD)).toEqual([]);
    expect(await readDeliveries(fakeDb(() => ({ data: null, error: null })).db, OLD)).toEqual([]);
    expect(await readDeliveries(fakeDb(() => failed).db, OLD)).toBeNull();
  });

  it('a later page that fails keeps what was already read', async () => {
    const { db } = fakeDb((from) => (from === 0 ? { data: full, error: null } : failed));
    expect(await readDeliveries(db, OLD)).toHaveLength(1000);
  });

  it('stops at 20,000 rows', async () => {
    const { db, calls } = fakeDb(() => ({ data: full, error: null }));
    expect(await readDeliveries(db, OLD)).toHaveLength(20_000);
    expect(calls.ranges).toHaveLength(20);
  });
});
