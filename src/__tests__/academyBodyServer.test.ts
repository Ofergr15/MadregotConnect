import { describe, it, expect } from 'vitest';
import { readBodyNights } from '@/lib/academy/body-server';

type Result = { data: unknown[] | null; error: { code?: string; message?: string } | null };

/** Records each read (columns + filters) and answers from a queue of results. */
function fakeDb(results: Result[]) {
  const calls: Array<{ cols: string; filters: Array<[string, string, unknown]> }> = [];
  const db = {
    from: () => ({
      select: (cols: string) => {
        const call = { cols, filters: [] as Array<[string, string, unknown]> };
        calls.push(call);
        const result = results[calls.length - 1];
        const chain: Record<string, unknown> = {
          eq: (c: string, v: unknown) => { call.filters.push(['eq', c, v]); return chain; },
          gte: (c: string, v: unknown) => { call.filters.push(['gte', c, v]); return chain; },
          lte: (c: string, v: unknown) => { call.filters.push(['lte', c, v]); return chain; },
          then: (res: (v: unknown) => unknown) => Promise.resolve(result).then(res),
        };
        return chain;
      },
    }),
  };
  return { db: db as never, calls };
}

describe('readBodyNights', () => {
  it('reads the 60-day window ending today for that athlete only', async () => {
    const { db, calls } = fakeDb([{ data: [], error: null }]);
    await readBodyNights(db, 'a1', '2026-12-17');
    expect(calls[0].filters).toEqual([
      ['eq', 'athlete_id', 'a1'],
      ['gte', 'date', '2026-10-18'],
      ['lte', 'date', '2026-12-17'],
    ]);
  });

  it('maps rows, trims the date to YYYY-MM-DD and nulls absent fields', async () => {
    const { db } = fakeDb([{
      data: [
        { date: '2026-12-16T00:00:00+00:00', sleep_seconds: 27000, resting_hr: 48, fetched_at: '2026-12-16T05:00:00Z' },
        { date: '2026-12-15', sleep_seconds: undefined, resting_hr: undefined },
      ],
      error: null,
    }]);
    expect(await readBodyNights(db, 'a1', '2026-12-17')).toEqual([
      { date: '2026-12-16', sleep_seconds: 27000, resting_hr: 48, fetched_at: '2026-12-16T05:00:00Z' },
      { date: '2026-12-15', sleep_seconds: null, resting_hr: null, fetched_at: null },
    ]);
  });

  it('keeps a real 0 (not null) for a reported zero', async () => {
    const { db } = fakeDb([{ data: [{ date: '2026-12-16', sleep_seconds: 0, resting_hr: 0 }], error: null }]);
    const [n] = await readBodyNights(db, 'a1', '2026-12-17');
    expect(n.sleep_seconds).toBe(0);
    expect(n.resting_hr).toBe(0);
  });

  it('before migration 123 (no fetched_at) it re-reads without that column', async () => {
    const { db, calls } = fakeDb([
      { data: null, error: { code: '42703', message: 'column "fetched_at" does not exist' } },
      { data: [{ date: '2026-12-16', sleep_seconds: 100, resting_hr: 50 }], error: null },
    ]);
    const nights = await readBodyNights(db, 'a1', '2026-12-17');
    expect(calls).toHaveLength(2);
    expect(calls[0].cols).toContain('fetched_at');
    expect(calls[1].cols).not.toContain('fetched_at');
    expect(nights).toEqual([{ date: '2026-12-16', sleep_seconds: 100, resting_hr: 50, fetched_at: null }]);
  });

  it('any other read error is an error, not "no nights", and is not retried', async () => {
    const { db, calls } = fakeDb([{ data: null, error: { code: '57014', message: 'timeout' } }]);
    await expect(readBodyNights(db, 'a1', '2026-12-17')).rejects.toMatchObject({ code: '57014' });
    expect(calls).toHaveLength(1);
  });

  it('before the table there are no nights', async () => {
    const { db } = fakeDb([{ data: null, error: { code: 'PGRST205', message: 'no table' } }]);
    expect(await readBodyNights(db, 'a1', '2026-12-17')).toEqual([]);
  });

  it('null data with no error is empty', async () => {
    const { db } = fakeDb([{ data: null, error: null }]);
    expect(await readBodyNights(db, 'a1', '2026-12-17')).toEqual([]);
  });
});
