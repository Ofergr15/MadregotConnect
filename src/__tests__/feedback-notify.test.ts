import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Behaviour of lib/feedback-notify.ts against a small in-memory Supabase that really
 * applies the filters. The wiring (cron, route, migration) is pinned as source text in
 * feedbackResolvedNotify.test.ts; this file runs the code.
 */
const { notifyAthlete } = vi.hoisted(() => ({ notifyAthlete: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: vi.fn() }));

import {
  RESOLVED_RECONCILE_WINDOW_HOURS,
  REVIEW_RESOLVED_KIND,
  notifyReportResolved,
  reconcileResolvedReports,
  reviewResolvedLedgerTag,
  type ResolvedReportRow,
} from '@/lib/feedback-notify';

type Row = Record<string, unknown>;
type Db = Parameters<typeof notifyReportResolved>[0];
type DbError = { code?: string; message: string };

const NOW = new Date('2026-12-18T09:00:00.000Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

function fakeDb(opts: {
  feedback?: Row[];
  ledger?: Row[];
  /** Columns the feedback table doesn't have: selecting one is a 42703, as in Postgres. */
  missing?: string[];
  feedbackError?: DbError;
  ledgerReadError?: DbError;
  ledgerWriteError?: DbError;
} = {}) {
  const tables: Record<string, Row[]> = {
    feedback: opts.feedback ?? [],
    scheduled_notifications: opts.ledger ?? [],
  };
  const feedbackSelects: string[] = [];
  const ledgerReads = { n: 0 };

  const from = (table: string) => {
    const filters: ((r: Row) => boolean)[] = [];
    /** An update or a delete, run over the rows the filters leave. */
    let change: ((rows: Row[]) => void) | null = null;
    let columns: string[] = [];
    const run = () => {
      if (change) { change(tables[table].filter((r) => filters.every((f) => f(r)))); return { data: null, count: null, error: null }; }
      if (table === 'scheduled_notifications') ledgerReads.n += 1;
      if (table === 'scheduled_notifications' && opts.ledgerReadError) {
        return { data: null, count: null, error: opts.ledgerReadError };
      }
      if (table === 'feedback') {
        if (opts.feedbackError) return { data: null, count: null, error: opts.feedbackError };
        const absent = columns.find((c) => opts.missing?.includes(c));
        if (absent) {
          return { data: null, count: null, error: { code: '42703', message: `column ${absent} does not exist` } };
        }
      }
      const rows = tables[table].filter((r) => filters.every((f) => f(r)));
      return {
        data: rows.map((r) => Object.fromEntries(columns.map((c) => [c, r[c]]))),
        count: rows.length,
        error: null,
      };
    };
    const query = {
      select(cols: string) {
        columns = cols.split(',').map((c) => c.trim());
        if (table === 'feedback') feedbackSelects.push(cols);
        return query;
      },
      eq(col: string, v: unknown) { filters.push((r) => r[col] === v); return query; },
      in(col: string, vs: unknown[]) { filters.push((r) => vs.includes(r[col])); return query; },
      order() { return query; },
      range() { return query; },
      not(col: string, _op: string, v: unknown) { filters.push((r) => (r[col] ?? null) !== v); return query; },
      gte(col: string, v: string) {
        filters.push((r) => typeof r[col] === 'string' && (r[col] as string) >= v);
        return query;
      },
      insert(row: Row) {
        if (opts.ledgerWriteError) return Promise.resolve({ error: opts.ledgerWriteError });
        if (tables[table].some((r) => r.id && r.id === row.id)) return Promise.resolve({ error: { code: '23505', message: 'duplicate key' } });
        tables[table].push(row);
        return Promise.resolve({ error: null });
      },
      update(values: Row) { change = (rows) => { for (const r of rows) Object.assign(r, values); }; return query; },
      delete() { change = (rows) => { for (const r of rows) tables[table].splice(tables[table].indexOf(r), 1); }; return query; },
      then(ok: (v: ReturnType<typeof run>) => unknown, fail?: (e: unknown) => unknown) {
        return Promise.resolve().then(run).then(ok, fail);
      },
    };
    return query;
  };

  return { db: { from } as unknown as Db, ledger: tables.scheduled_notifications, feedbackSelects, ledgerReads };
}

const report = (over: Partial<ResolvedReportRow> = {}): ResolvedReportRow => ({
  id: 'r1', athlete_id: 'a1', message: 'The map is blank', fixed_in_version: '9.8.7', ticket_no: 42, ...over,
});
const closed = (id: string, over: Row = {}): Row => ({
  id, athlete_id: `athlete-${id}`, message: `message ${id}`, status: 'done',
  resolved_at: hoursAgo(1), fixed_in_version: null, ticket_no: null, ...over,
});
const ledgerRow = (id: string, over: Row = {}): Row => ({
  kind: REVIEW_RESOLVED_KIND, url: `#ledger:${reviewResolvedLedgerTag(id)}`, ...over,
});

beforeEach(() => {
  notifyAthlete.mockReset().mockResolvedValue({ subscriptions: 1, delivered: 1 });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

describe('notifyReportResolved', () => {
  it.each([{ category: 'account' }, { context: { kind: 'delete-account' } }])('a request to delete the account (%o): nobody is told, by either path', async (mark) => {
    const { db, ledger } = fakeDb({ feedback: [{ id: 'r1', athlete_id: 'a1', message: 'x', status: 'done', resolved_at: hoursAgo(1), ...mark }] });
    expect(await notifyReportResolved(db, report(mark))).toBe('not-a-report');
    expect(await reconcileResolvedReports(db, NOW)).toMatchObject({ available: true, considered: 0, sent: 0 });
    expect(notifyAthlete).not.toHaveBeenCalled();
    expect(ledger).toHaveLength(0);
  });

  it('notifies the reporter and records one ledger row', async () => {
    const { db, ledger } = fakeDb();
    expect(await notifyReportResolved(db, report())).toBe('sent');

    expect(notifyAthlete).toHaveBeenCalledTimes(1);
    expect(notifyAthlete.mock.calls[0][0]).toMatchObject({
      athleteId: 'a1', kind: 'review_resolved', actorAthleteId: null,
      url: '/dashboard/review', tag: 'review-resolved-r1',
    });
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      kind: 'review_resolved', url: '#ledger:review-resolved-r1',
      audience_type: 'athlete', audience_id: 'a1', status: 'sent', sent_count: 1,
    });
  });

  it('puts the message, ticket number and fix version in the copy, in both languages', async () => {
    await notifyReportResolved(fakeDb().db, report());
    const { copy } = notifyAthlete.mock.calls[0][0];
    for (const locale of ['he', 'en']) {
      const { title, body } = copy(locale);
      expect(title).toContain('#42');
      expect(body).toContain('The map is blank');
      expect(body).toContain('9.8.7');
    }
  });

  it('names no version or ticket when the row has neither, and survives an empty message', async () => {
    await notifyReportResolved(fakeDb().db, { id: 'r1', athlete_id: 'a1', message: null });
    const { copy } = notifyAthlete.mock.calls[0][0];
    for (const locale of ['he', 'en']) {
      const { title, body } = copy(locale);
      expect(title).not.toContain('#');
      expect(body.length).toBeGreaterThan(0);
      expect(`${title}${body}`).not.toMatch(/null|undefined|\d/);
    }
  });

  it('does nothing for a report with no author', async () => {
    const { db, ledger } = fakeDb();
    expect(await notifyReportResolved(db, report({ athlete_id: null }))).toBe('no-reporter');
    expect(notifyAthlete).not.toHaveBeenCalled();
    expect(ledger).toHaveLength(0);
  });

  it('sends once for the same report, however often it is called', async () => {
    const { db, ledger } = fakeDb();
    expect(await notifyReportResolved(db, report())).toBe('sent');
    expect(await notifyReportResolved(db, report())).toBe('already');
    expect(notifyAthlete).toHaveBeenCalledTimes(1);
    expect(ledger).toHaveLength(1);
  });

  it("is not silenced by another report's ledger row or another kind's", async () => {
    const { db } = fakeDb({ ledger: [ledgerRow('r2'), ledgerRow('r1', { kind: 'approval' })] });
    expect(await notifyReportResolved(db, report())).toBe('sent');
  });

  it('writes no ledger row when the send throws, so a later pass can retry', async () => {
    const { db, ledger } = fakeDb();
    notifyAthlete.mockRejectedValueOnce(new Error('push down'));
    await expect(notifyReportResolved(db, report())).rejects.toThrow('push down');
    expect(ledger).toHaveLength(0);
    expect(await notifyReportResolved(db, report())).toBe('sent');
  });

  it('the row is there, with its mark, before the send; afterwards it reads as before', async () => {
    const { db, ledger } = fakeDb();
    let during: Row | null = null;
    notifyAthlete.mockImplementationOnce(async () => { during = { ...ledger[0] }; });
    await notifyReportResolved(db, report());
    expect(during).toMatchObject({ url: '#ledger:review-resolved-r1', sent_count: 0, body_en: expect.any(String) });
    expect(ledger).toEqual([expect.objectContaining({ title_he: 'review resolved', body_he: 'review-resolved-r1', sent_count: 1, body_en: null })]);
  });

  it('cut between the send and the record: neither the route nor a pass tells them again', async () => {
    const { db } = fakeDb({ feedback: [closed('r1')] });
    notifyAthlete.mockImplementationOnce(() => new Promise(() => {}));
    void notifyReportResolved(db, report());
    await vi.waitFor(() => expect(notifyAthlete).toHaveBeenCalledTimes(1));
    expect(await notifyReportResolved(db, report())).toBe('already');
    expect((await reconcileResolvedReports(db, NOW)).sent).toBe(0);
    expect(notifyAthlete).toHaveBeenCalledTimes(1);
  });

  it('the route and a pass at one moment: told once', async () => {
    const { db, ledger } = fakeDb({ feedback: [closed('r1')] });
    const [one, pass] = await Promise.all([notifyReportResolved(db, report()), reconcileResolvedReports(db, NOW)]);
    expect((one === 'sent' ? 1 : 0) + pass.sent).toBe(1);
    expect(notifyAthlete).toHaveBeenCalledTimes(1);
    expect(ledger).toHaveLength(1);
  });

  it('the row could not be written by the route: not told now, and the next pass tells them once', async () => {
    const opts: Parameters<typeof fakeDb>[0] = { feedback: [closed('r1')], ledgerWriteError: { code: '57014', message: 'timeout' } };
    const { db } = fakeDb(opts);
    await expect(notifyReportResolved(db, report())).rejects.toThrow(/ledger not written: 57014/);
    expect(notifyAthlete).not.toHaveBeenCalled();
    delete opts!.ledgerWriteError;
    expect((await reconcileResolvedReports(db, NOW)).ids).toEqual(['r1']);
    expect((await reconcileResolvedReports(db, NOW)).ids).toEqual([]);
    expect(notifyAthlete).toHaveBeenCalledTimes(1);
  });

  it('the send threw after something left: not told again', async () => {
    const { db, ledger } = fakeDb({ feedback: [closed('r1')] });
    notifyAthlete.mockImplementationOnce(async (o: { onStart: () => void }) => { o.onStart(); throw new Error('down'); });
    await expect(notifyReportResolved(db, report())).rejects.toThrow('down');
    expect(ledger).toHaveLength(1);
    expect((await reconcileResolvedReports(db, NOW)).sent).toBe(0);
  });

  it('does not send when the ledger cannot be read', async () => {
    const { db, ledger } = fakeDb({ ledgerReadError: { message: 'timeout' } });
    await expect(notifyReportResolved(db, report())).rejects.toThrow(/ledger read failed: timeout/);
    expect(notifyAthlete).not.toHaveBeenCalled();
    expect(ledger).toHaveLength(0);
  });
});

describe('reconcileResolvedReports', () => {
  it('tells each recently closed report once, and the next pass is quiet', async () => {
    const { db } = fakeDb({ feedback: [closed('r1'), closed('r2')] });
    expect(await reconcileResolvedReports(db, NOW))
      .toEqual({ available: true, considered: 2, sent: 2, ids: ['r1', 'r2'] });
    expect(await reconcileResolvedReports(db, NOW))
      .toEqual({ available: true, considered: 2, sent: 0, ids: [] });
    expect(notifyAthlete).toHaveBeenCalledTimes(2);
  });

  it('skips open, authorless, unstamped and too-old reports', async () => {
    const { db } = fakeDb({
      feedback: [
        closed('open', { status: 'new' }),
        closed('authorless', { athlete_id: null }),
        closed('unstamped', { resolved_at: null }),
        closed('old', { resolved_at: hoursAgo(RESOLVED_RECONCILE_WINDOW_HOURS + 1) }),
        closed('edge', { resolved_at: hoursAgo(RESOLVED_RECONCILE_WINDOW_HOURS) }),
      ],
    });
    expect((await reconcileResolvedReports(db, NOW)).ids).toEqual(['edge']);
  });

  it('counts a report the route already told as considered, not sent', async () => {
    const { db } = fakeDb({ feedback: [closed('r1'), closed('r2')], ledger: [ledgerRow('r1')] });
    expect(await reconcileResolvedReports(db, NOW))
      .toEqual({ available: true, considered: 2, sent: 1, ids: ['r2'] });
  });

  it('answers a healthy empty pass when nothing was closed', async () => {
    expect(await reconcileResolvedReports(fakeDb().db, NOW))
      .toEqual({ available: true, considered: 0, sent: 0, ids: [] });
  });

  it('retries without the newer columns when they are missing, and still sends', async () => {
    const { db, feedbackSelects } = fakeDb({ feedback: [closed('r1')], missing: ['fixed_in_version'] });
    expect((await reconcileResolvedReports(db, NOW)).ids).toEqual(['r1']);
    expect(feedbackSelects).toHaveLength(2);
    expect(feedbackSelects[1]).toBe('id, athlete_id, message, category');
  });

  it('reports unavailable when resolved_at itself is missing', async () => {
    // Both selects fail: the filter column is what's absent, not a selected one.
    const { db, feedbackSelects } = fakeDb({
      feedback: [closed('r1')], feedbackError: { code: '42703', message: 'column resolved_at does not exist' },
    });
    expect(await reconcileResolvedReports(db, NOW))
      .toEqual({ available: false, considered: 0, sent: 0, ids: [] });
    expect(feedbackSelects).toHaveLength(2);
  });

  it('does not retry an error that is not a missing column', async () => {
    const { db, feedbackSelects } = fakeDb({ feedbackError: { code: '57014', message: 'timeout' } });
    expect((await reconcileResolvedReports(db, NOW)).available).toBe(false);
    expect(feedbackSelects).toHaveLength(1);
  });

  it('carries on past one failed send and picks it up on the next pass', async () => {
    const { db } = fakeDb({ feedback: [closed('r1'), closed('r2')] });
    notifyAthlete.mockRejectedValueOnce(new Error('push down'));
    expect(await reconcileResolvedReports(db, NOW))
      .toEqual({ available: true, considered: 2, sent: 1, ids: ['r2'] });
    expect((await reconcileResolvedReports(db, NOW)).ids).toEqual(['r1']);
  });

  it('asks the ledger once for all the reports already told (Sentry WEB-6)', async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `r${i}`);
    const { db, ledgerReads } = fakeDb({ feedback: ids.map((id) => closed(id)), ledger: ids.map((id) => ledgerRow(id)) });
    expect(await reconcileResolvedReports(db, NOW))
      .toEqual({ available: true, considered: 30, sent: 0, ids: [] });
    expect(ledgerReads.n).toBe(1);
  });

  it('sends nothing while the ledger is unreadable', async () => {
    const { db } = fakeDb({ feedback: [closed('r1')], ledgerReadError: { message: 'timeout' } });
    expect(await reconcileResolvedReports(db, NOW))
      .toEqual({ available: true, considered: 1, sent: 0, ids: [] });
    expect(notifyAthlete).not.toHaveBeenCalled();
  });
});
