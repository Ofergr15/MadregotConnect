// WG-17: "new", and "read the plan", count from the day a week went out, not from the day its draft was made.
import { describe, expect, it } from 'vitest';
import { firstPublishedAt } from '@/lib/plans/first-published';

const MADE = '2026-12-21T10:00:00Z';
const OUT = '2026-12-26T18:00:00Z';
type Answer = { data: Array<{ published_at: string | null }> | null; error: unknown };
const dbWith = (answer: Answer, asked: string[] = []) => {
  const q: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'not', 'order', 'limit']) q[m] = () => q;
  q.then = (ok: (v: Answer) => unknown) => Promise.resolve(answer).then(ok);
  return { from: (t: string) => { asked.push(t); return q; } } as never;
};
const row = { id: 'p1', created_at: MADE };

describe('firstPublishedAt', () => {
  it('is the first publish, when the row was a draft before it', async () => {
    expect(await firstPublishedAt(dbWith({ data: [{ published_at: OUT }], error: null }), row)).toBe(OUT);
  });
  it('is when the row was made: no version, no table yet, or a version from before the row', async () => {
    expect(await firstPublishedAt(dbWith({ data: [], error: null }), row)).toBe(MADE);
    expect(await firstPublishedAt(dbWith({ data: null, error: { code: '42P01', message: 'no table' } }), row, { strict: true })).toBe(MADE);
    expect(await firstPublishedAt(dbWith({ data: [{ published_at: '2026-12-01T10:00:00Z' }], error: null }), row)).toBe(MADE);
  });
  it('a failed read: the row for the badge, an error for who asks strictly', async () => {
    const down: Answer = { data: null, error: { code: '57014', message: 'timeout' } };
    expect(await firstPublishedAt(dbWith(down), row)).toBe(MADE);
    await expect(firstPublishedAt(dbWith(down), row, { strict: true })).rejects.toMatchObject({ code: '57014' });
  });
  it('without an id nothing is asked', async () => {
    const asked: string[] = [];
    expect(await firstPublishedAt(dbWith({ data: [], error: null }, asked), { created_at: MADE })).toBe(MADE);
    expect(asked).toEqual([]);
  });
});
