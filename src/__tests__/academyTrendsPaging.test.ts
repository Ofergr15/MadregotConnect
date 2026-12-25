// /api/academy/trends paged the trainees' runs with .range() and no .order(): Postgres
// gives no order without ORDER BY, so pages can come back in different orders and a
// walk past 1000 rows counts some runs twice and never sees others. The mock does
// exactly that to an unordered query.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CAP = 1000;
// 750 runs this activity week (Mon 11-23), 750 the week before (Mon 11-16).
const runs = Array.from({ length: 1500 }, (_, i) => ({
  id: `r${String(i).padStart(5, '0')}`, distance: 1000, activity_type: 'running',
  start_time: i < 750 ? '2026-11-24T06:00:00+00:00' : '2026-11-17T06:00:00+00:00',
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
    if (table === 'athletes') return res({ data: [{ id: 'a1', is_academy: true, approved: true, academy_joined_on: null }], error: null });
    const rows = ordered ? runs : (unorderedCalls++ % 2 ? [...runs].reverse() : runs);
    const [f, t] = range;
    return res({ data: rows.slice(f, Math.min(t + 1, f + CAP)), error: null });
  };
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => q(t) }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'staff' } }) }));
vi.mock('@/lib/academy/pairing-server', () => ({ visibleTraineeIds: async () => null }));
const grade = vi.fn(async (_o: { weekStart: string }) => ({ athletes: [] as unknown[] }));
vi.mock('@/lib/academy/report', async (orig) => ({
  ...(await orig<object>()),
  computeAcademyWeekAdherence: (o: { weekStart: string }) => grade(o),
}));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-26T10:00:00Z')); // Thursday; plan week from Sun 11-22
});
afterEach(() => { vi.useRealTimers(); });

describe('GET /api/academy/trends', () => {
  it('puts every run in its week once past the 1000-row page', async () => {
    const { GET } = await import('@/app/api/academy/trends/route');
    const body = await (await GET(new Request('http://x/api/academy/trends?weeks=2'))).json();
    expect(body.weeks.map((w: { weekStart: string; runs: number }) => [w.weekStart, w.runs])).toEqual([
      ['2026-11-15', 750],
      ['2026-11-22', 750],
    ]);
  });

  it('a week that could not be graded is not "nothing planned", and the other weeks stay', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    grade.mockImplementation(async ({ weekStart }) => {
      if (weekStart === '2026-11-15') throw new Error('timeout');
      return { athletes: [{ athleteId: 'a1', week: { plannedCount: 4, completedCount: 3 } }] };
    });
    const { GET } = await import('@/app/api/academy/trends/route');
    const { weeks } = await (await GET(new Request('http://x/api/academy/trends?weeks=2'))).json();
    expect(weeks[0]).toMatchObject({ weekStart: '2026-11-15', completionRate: null, completionMissing: true, runs: 750 });
    expect(weeks[1].completionRate).toBe(0.75);
    expect(weeks[1].completionMissing).toBeUndefined();
  });
});
