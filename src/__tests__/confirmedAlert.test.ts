import { beforeEach, describe, expect, it, vi } from 'vitest';

// The watchdog behind "a management alert has to be seen": a pending check is dropped once
// any recipient's phone has reported showing a push, and otherwise an email goes to the same
// people saying the notification system has a problem. Synthetic data only.

type Row = Record<string, unknown>;
const state = {
  settings: null as string | null,
  subs: [] as Row[],
  athletes: [] as Row[],
  written: [] as string[],
  /** Every push_subscriptions / athletes query, with its IN list. */
  queries: [] as Array<{ table: string; ids: string[] }>,
  /** Make the Nth (0-based) query on a table answer with an error. */
  failOn: {} as Record<string, number[]>,
};

/** A thenable PostgREST-ish builder over `rows`: in / gte / order / range, awaited at any point. */
function query(table: string, rows: Row[]) {
  const n = state.queries.filter((q) => q.table === table).length;
  const entry = { table, ids: [] as string[] };
  state.queries.push(entry);
  let out = rows;
  let range: [number, number] | null = null;
  const b = {
    in: (c: string, ids: string[]) => { entry.ids = ids; out = out.filter((r) => ids.includes(r[c] as string)); return b; },
    gte: (c: string, v: string) => { out = out.filter((r) => r[c] != null && String(r[c]) >= v); return b; },
    order: () => b,
    range: (from: number, to: number) => { range = [from, to]; return b; },
    then: (res: (v: { data: Row[] | null; error: unknown }) => unknown) => {
      if ((state.failOn[table] || []).includes(n)) return Promise.resolve({ data: null, error: { message: 'boom' } }).then(res);
      const data = range ? out.slice(range[0], range[1] + 1) : out.slice(0, 1000);
      return Promise.resolve({ data, error: null }).then(res);
    },
  };
  return b;
}

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      if (table === 'app_settings') {
        return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state.settings === null ? null : { value: state.settings } }) }) }),
          upsert: async (row: { value: string }) => { state.written.push(row.value); state.settings = row.value; return { error: null }; },
        };
      }
      return { select: () => query(table, table === 'push_subscriptions' ? state.subs : state.athletes) };
    },
  }),
}));
const sendEmail = vi.fn(async (_o: { to: string[]; template: string; html: string }) => ({ ok: true }));
vi.mock('@/lib/email', () => ({ sendEmail: (o: { to: string[]; template: string; html: string }) => sendEmail(o) }));
vi.mock('@/lib/notifications/routing', () => ({ recipientsForKind: async () => null }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async () => ({ recipients: 0, sent: 0 }), staffRecipientIds: async () => [] }));

const { verifyPendingAlerts, confirmedSince, CHECK_AFTER_MS } = await import('@/lib/notifications/confirmed-alert');

const T0 = Date.parse('2026-12-01T10:00:00Z');
const pending = (over: Row = {}) => ({ tag: 'alert-a', title: 'Alert <b>', sentAt: new Date(T0).toISOString(), ids: ['a1', 'a2'], ...over });

beforeEach(() => {
  state.settings = null; state.subs = []; state.written = []; state.queries = []; state.failOn = {};
  state.athletes = [{ id: 'a1', email: 'one@example.test' }, { id: 'a2', email: 'two@example.test' }];
  sendEmail.mockClear();
});

describe('verifyPendingAlerts', () => {
  it('does nothing and writes nothing when no check is due yet', async () => {
    state.settings = JSON.stringify([pending()]);
    expect(await verifyPendingAlerts(T0 + CHECK_AFTER_MS - 1)).toEqual([]);
    expect(state.written).toEqual([]);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('drops a confirmed alert without emailing anyone', async () => {
    state.settings = JSON.stringify([pending()]);
    state.subs = [{ athlete_id: 'a2', last_success_at: new Date(T0 + 60_000).toISOString() }];
    expect(await verifyPendingAlerts(T0 + CHECK_AFTER_MS)).toEqual([{ tag: 'alert-a', confirmed: 1, of: 2 }]);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(JSON.parse(state.written[0])).toEqual([]);
  });

  it('emails every recipient once, escaped, when no phone showed it, then drops the check', async () => {
    state.settings = JSON.stringify([pending()]);
    state.subs = [{ athlete_id: 'a1', last_success_at: new Date(T0 - 1000).toISOString() }]; // before the send: proves nothing
    expect(await verifyPendingAlerts(T0 + CHECK_AFTER_MS)).toEqual([{ tag: 'alert-a', confirmed: 0, of: 2 }]);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const arg = sendEmail.mock.calls[0][0];
    expect(arg.template).toBe('push_not_seen');
    expect(arg.to.sort()).toEqual(['one@example.test', 'two@example.test']);
    expect(arg.html).toContain('Alert &lt;b&gt;');
    expect(arg.html).not.toContain('Alert <b>');
    expect(JSON.parse(state.written[0])).toEqual([]);
  });

  it('keeps checks that are not due yet when it drops the due ones', async () => {
    state.settings = JSON.stringify([pending(), pending({ tag: 'alert-b', sentAt: new Date(T0 + 4 * 60_000).toISOString() })]);
    state.subs = [{ athlete_id: 'a1', last_success_at: new Date(T0 + 1000).toISOString() }];
    await verifyPendingAlerts(T0 + CHECK_AFTER_MS);
    expect(JSON.parse(state.written[0]).map((p: { tag: string }) => p.tag)).toEqual(['alert-b']);
  });

  it('treats corrupt stored JSON as nothing pending', async () => {
    state.settings = '{not json';
    expect(await verifyPendingAlerts(T0 + CHECK_AFTER_MS)).toEqual([]);
  });
});

describe('verifyPendingAlerts batching', () => {
  const at = (ms: number) => new Date(T0 + ms).toISOString();
  const count = (table: string) => state.queries.filter((q) => q.table === table).length;
  const mixed = () => {
    state.athletes = [
      { id: 'a1', email: 'one@example.test' }, { id: 'a2', email: 'two@example.test' },
      { id: 'b1', email: 'shared@example.test' }, { id: 'b2', email: 'shared@example.test' }, { id: 'b3', email: null },
      { id: 'c1', email: 'c@example.test' },
    ];
    state.settings = JSON.stringify([
      pending({ tag: 'confirmed', ids: ['a1', 'a2'] }),
      pending({ tag: 'stale-report', sentAt: at(60_000), ids: ['a1', 'b1'] }), // a1 reported at +30s: before this send
      pending({ tag: 'dupe-emails', ids: ['b1', 'b2', 'b3'] }),
      pending({ tag: 'empty', ids: [] }),
      pending({ tag: 'later', sentAt: at(10 * 60_000), ids: ['c1'] }), // not due
    ]);
    state.subs = [
      { id: 's1', athlete_id: 'a1', last_success_at: at(30_000) },
      { id: 's2', athlete_id: 'a1', last_success_at: at(20_000) },
      { id: 's3', athlete_id: 'b1', last_success_at: at(-5_000) },
      { id: 's4', athlete_id: 'c1', last_success_at: at(11 * 60_000) },
    ];
  };
  const expected = [
    { tag: 'confirmed', confirmed: 1, of: 2 },
    { tag: 'stale-report', confirmed: 0, of: 2 },
    { tag: 'dupe-emails', confirmed: 0, of: 3 },
    { tag: 'empty', confirmed: 0, of: 0 },
  ];
  const emailsByTitle = () => sendEmail.mock.calls.map((c) => [...c[0].to].sort());

  it('N due alerts → one push_subscriptions query and one athletes query, same per-alert outcomes', async () => {
    mixed();
    expect(await verifyPendingAlerts(T0 + 2 * CHECK_AFTER_MS)).toEqual(expected);
    expect(count('push_subscriptions')).toBe(1);
    expect(count('athletes')).toBe(1);
    expect(state.queries.find((q) => q.table === 'push_subscriptions')!.ids.sort()).toEqual(['a1', 'a2', 'b1', 'b2', 'b3']);
    expect(state.queries.find((q) => q.table === 'athletes')!.ids.sort()).toEqual(['a1', 'b1', 'b2', 'b3']);
    expect(emailsByTitle()).toEqual([['one@example.test', 'shared@example.test'], ['shared@example.test']]);
    expect(JSON.parse(state.written[0]).map((p: { tag: string }) => p.tag)).toEqual(['later']);
  });

  it('skips the athletes query entirely when every due alert was confirmed', async () => {
    state.settings = JSON.stringify([pending({ tag: 'x' }), pending({ tag: 'y', ids: ['a2'] })]);
    state.subs = [{ id: 's1', athlete_id: 'a2', last_success_at: at(1000) }];
    expect(await verifyPendingAlerts(T0 + CHECK_AFTER_MS)).toEqual([{ tag: 'x', confirmed: 1, of: 2 }, { tag: 'y', confirmed: 1, of: 1 }]);
    expect(count('push_subscriptions')).toBe(1);
    expect(count('athletes')).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('makes no lookups at all when every due alert has no recipients', async () => {
    state.settings = JSON.stringify([pending({ ids: [] })]);
    expect(await verifyPendingAlerts(T0 + CHECK_AFTER_MS)).toEqual([{ tag: 'alert-a', confirmed: 0, of: 0 }]);
    expect(state.queries).toEqual([]);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('pages past the 1000-row cap so a confirming device on page 2 still counts', async () => {
    // 1000 of a1's devices fill page 1; a2's only report sits on page 2.
    state.settings = JSON.stringify([pending({ ids: ['a1', 'a2'] })]);
    state.subs = Array.from({ length: 1000 }, (_, i): Row => ({ id: `s${String(i).padStart(4, '0')}`, athlete_id: 'a1', last_success_at: at(1000) }))
      .concat([{ id: 'z', athlete_id: 'a2', last_success_at: at(1000) }]);
    expect(await verifyPendingAlerts(T0 + CHECK_AFTER_MS)).toEqual([{ tag: 'alert-a', confirmed: 2, of: 2 }]);
    expect(count('push_subscriptions')).toBeGreaterThan(1);
  });

  it('a failed batched read falls back to the per-alert reads, with today\'s outcomes', async () => {
    mixed();
    state.failOn = { push_subscriptions: [0], athletes: [0] };
    expect(await verifyPendingAlerts(T0 + 2 * CHECK_AFTER_MS)).toEqual(expected);
    expect(emailsByTitle()).toEqual([['one@example.test', 'shared@example.test'], ['shared@example.test']]);
  });

  it('a per-alert fallback read that also fails only affects its own alert (unconfirmed → email)', async () => {
    mixed();
    // batched read fails, then the fallback read for the 1st alert ('confirmed') fails too.
    state.failOn = { push_subscriptions: [0, 1] };
    const res = await verifyPendingAlerts(T0 + 2 * CHECK_AFTER_MS);
    expect(res).toEqual([{ tag: 'confirmed', confirmed: 0, of: 2 }, ...expected.slice(1)]);
    expect(sendEmail).toHaveBeenCalledTimes(3);
  });
});

describe('confirmedSince', () => {
  it('counts distinct athletes, not devices', async () => {
    state.subs = [
      { athlete_id: 'a1', last_success_at: new Date(T0 + 1000).toISOString() },
      { athlete_id: 'a1', last_success_at: new Date(T0 + 2000).toISOString() },
    ];
    expect(await confirmedSince(['a1', 'a2'], new Date(T0).toISOString())).toBe(1);
  });
});
