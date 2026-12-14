// The academy home's journey tiles paged the trainee's runs with .range() and no
// .order(): Postgres gives no order without ORDER BY, so pages can come back in
// different orders and a walk past 1000 rows counts some runs twice and never sees
// others. The mock does exactly that to an unordered query.
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/stream/server', () => ({ getStreamServerClient: () => null }));
import { loadJourneyActivities } from '@/lib/academy/me-reads';

const CAP = 1000;
// 1,500 runs; the last one is the longest.
const runs = Array.from({ length: 1500 }, (_, i) => ({
  id: `r${String(i).padStart(5, '0')}`, distance: i === 1499 ? 42195 : 1000 + i, activity_type: 'running',
}));

function db() {
  let unorderedCalls = 0;
  return {
    from: () => {
      let range: [number, number] = [0, Infinity];
      let ordered = false;
      const b: Record<string, unknown> = {};
      for (const k of ['select', 'eq', 'or', 'gte']) b[k] = () => b;
      b.order = () => { ordered = true; return b; };
      b.range = (f: number, t: number) => { range = [f, t]; return b; };
      b.then = (res: (v: unknown) => void) => {
        const rows = ordered ? runs : (unorderedCalls++ % 2 ? [...runs].reverse() : runs);
        const [f, t] = range;
        return res({ data: rows.slice(f, Math.min(t + 1, f + CAP)), error: null });
      };
      return b;
    },
  };
}

describe('loadJourneyActivities', () => {
  it('sums every run once past the 1000-row page', async () => {
    const got = await loadJourneyActivities(db() as never, 'a1', null);
    const meters = runs.reduce((s, r) => s + r.distance, 0);
    expect(got).toEqual({ runs: 1500, meters, longest: 42195 });
  });
});
