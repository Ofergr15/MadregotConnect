// /api/academy/stats paged the academy's whole run history with .range() and no
// .order(): Postgres gives no order without ORDER BY, so each page can come back
// in a different order and a walk past 1000 rows counts some runs twice and never
// sees others. The mock below does exactly that to an unordered query.
import { describe, expect, it, vi } from 'vitest';

const CAP = 1000;
const runs = Array.from({ length: 1500 }, (_, i) => ({
  id: `r${String(i).padStart(5, '0')}`, athlete_id: i < 750 ? 'a1' : 'a2',
  distance: 1000, duration: 300, start_time: '2025-01-01T06:00:00+00:00', activity_type: 'running',
}));
let unorderedCalls = 0;

function q(table: string) {
  let range: [number, number] = [0, Infinity];
  let ordered = false;
  const b: Record<string, unknown> = {};
  for (const k of ['select', 'eq', 'or', 'in', 'gte']) b[k] = () => b;
  b.order = () => { ordered = true; return b; };
  b.range = (f: number, t: number) => { range = [f, t]; return b; };
  b.then = (res: (v: unknown) => void) => {
    if (table === 'athletes') {
      return res({ data: [{ id: 'a1', name: 'A', group_id: null, is_academy: true }, { id: 'a2', name: 'B', group_id: null, is_academy: true }], error: null });
    }
    // Unordered: every other request comes back in the opposite order.
    const rows = ordered ? runs : (unorderedCalls++ % 2 ? [...runs].reverse() : runs);
    const [f, t] = range;
    return res({ data: rows.slice(f, Math.min(t + 1, f + CAP)), error: null });
  };
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => q(t) }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'staff' } }) }));
vi.mock('@/lib/academy/pairing-server', () => ({ visibleTraineeIds: async () => null }));

describe('GET /api/academy/stats', () => {
  it('counts every run once past the 1000-row page', async () => {
    const { GET } = await import('@/app/api/academy/stats/route');
    const body = await (await GET(new Request('http://x/api/academy/stats'))).json();
    expect(body.team.totalRuns).toBe(1500);
    const byId = Object.fromEntries(body.athletes.map((a: { athleteId: string; totalRuns: number }) => [a.athleteId, a.totalRuns]));
    expect(byId).toEqual({ a1: 750, a2: 750 });
  });
});
