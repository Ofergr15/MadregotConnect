import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  rows: [] as unknown[] | null,
  summaries: {} as Record<string, unknown>,
  throwFor: new Set<string>(),
}));

vi.mock('@/lib/features/server', () => ({ enablementRows: async () => h.rows }));
vi.mock('@/lib/week-story/server', () => ({
  loadWeekSummary: async (_db: unknown, id: string) => {
    if (h.throwFor.has(id)) throw new Error('boom');
    return h.summaries[id] ?? null;
  },
}));

import { dryRunWeekSummaryPush } from '@/lib/weekly-summary/summary-push-server';

type Row = Record<string, unknown>;

/** A chainable stand-in for `db.from('athletes').select(cols).eq().eq()`. */
function fakeDb(athletes: Row[], opts: { failFirstSelect?: boolean; failAlways?: boolean } = {}) {
  const selects: string[] = [];
  const db = {
    from: () => ({
      select: (cols: string) => {
        selects.push(cols);
        const failing = opts.failAlways || (opts.failFirstSelect && selects.length === 1);
        const result = failing ? { data: null, error: { message: 'bad column' } } : { data: athletes, error: null };
        const chain: Record<string, unknown> = {
          eq: () => chain,
          then: (res: (v: unknown) => unknown) => Promise.resolve(result).then(res),
        };
        return chain;
      },
    }),
  };
  return { db: db as never, selects };
}

const WINDOW = { weekStart: '2026-11-23', weekEnd: '2026-11-29' };
// Sunday 19:00 Israel (winter) — nobody is inside quiet hours.
const NOW = new Date('2026-11-29T17:00:00Z');
const CLUB_ON = [{ feature: 'week_summary_push', scope_type: 'club', scope_id: '*', enabled: true }];

const member = (id: string, extra: Row = {}): Row => ({
  id, role: 'runner', status: 'active', group_id: null, extra_roles: [], is_academy: false, notification_prefs: null, ...extra,
});
const summary = (km: number, runs: number) => ({
  numbers: { km, runs, planShare: null }, paceSeconds: null, highlight: { text: 'well done' },
});

beforeEach(() => {
  h.rows = CLUB_ON;
  h.summaries = {};
  h.throwFor = new Set();
});

describe('dryRunWeekSummaryPush', () => {
  it('with the flag off nobody is a recipient and no summary is read', async () => {
    h.rows = [];
    h.summaries = { a: summary(10, 2) };
    const { db } = fakeDb([member('a'), member('b')]);
    const r = await dryRunWeekSummaryPush(db, WINDOW, NOW);
    expect(r.dryRun).toBe(true);
    expect(r.members).toBe(2);
    expect(r.skipped.flag_off).toBe(2);
    expect(r.wouldSend).toEqual([]);
  });

  it('a missing enablement table (null) reads as off, not as a crash', async () => {
    h.rows = null;
    const { db } = fakeDb([member('a')]);
    const r = await dryRunWeekSummaryPush(db, WINDOW, NOW);
    expect(r.skipped.flag_off).toBe(1);
  });

  it('lists who would get what, and counts a week with no runs as no_runs', async () => {
    h.summaries = { a: summary(12.34, 3) };
    const { db } = fakeDb([member('a'), member('b')]);
    const r = await dryRunWeekSummaryPush(db, WINDOW, NOW);
    expect(r.wouldSend).toHaveLength(1);
    expect(r.wouldSend[0]).toMatchObject({ athleteId: 'a', km: 12.34, runs: 3, url: '/feed' });
    expect(r.wouldSend[0].body).toContain('12.3');
    expect(r.skipped.no_runs).toBe(1);
    expect(r.failed).toBe(0);
  });

  it('a failed summary read is counted, not thrown, and does not drop the others', async () => {
    h.summaries = { a: summary(5, 1), c: summary(7, 1) };
    h.throwFor = new Set(['b']);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { db } = fakeDb([member('a'), member('b'), member('c')]);
    const r = await dryRunWeekSummaryPush(db, WINDOW, NOW);
    expect(r.failed).toBe(1);
    expect(r.wouldSend.map((w) => w.athleteId).sort()).toEqual(['a', 'c']);
  });

  it('reads more members than one batch', async () => {
    const ids = Array.from({ length: 19 }, (_, i) => `m${i}`);
    h.summaries = Object.fromEntries(ids.map((id) => [id, summary(1, 1)]));
    const { db } = fakeDb(ids.map((id) => member(id)));
    const r = await dryRunWeekSummaryPush(db, WINDOW, NOW);
    expect(r.wouldSend).toHaveLength(19);
  });

  it('falls back to the pre-127 column list when extra_roles is missing', async () => {
    h.summaries = { a: summary(3, 1) };
    const { db, selects } = fakeDb([member('a')], { failFirstSelect: true });
    const r = await dryRunWeekSummaryPush(db, WINDOW, NOW);
    expect(selects).toHaveLength(2);
    expect(selects[0]).toContain('extra_roles');
    expect(selects[1]).not.toContain('extra_roles');
    expect(r.wouldSend).toHaveLength(1);
  });

  it('throws when the member read fails both times', async () => {
    const { db } = fakeDb([], { failAlways: true });
    await expect(dryRunWeekSummaryPush(db, WINDOW, NOW)).rejects.toThrow('bad column');
  });
});
