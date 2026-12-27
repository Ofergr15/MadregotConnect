// /api/public/stats paged the season's activities with `.range()` and no ORDER BY, so
// PostgREST was free to order each page differently (runs counted twice, others never),
// and a page that errored ended the walk quietly — a partial total memoised and
// CDN-cached as the season's. The fake below plays an unordered table: without
// `.order('id')` every request comes back in a different order.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const N = 2500;
const ALL = Array.from({ length: N }, (_, i) => ({ id: `r${String(i).padStart(5, '0')}`, distance: 1000, duration: 360, athlete_id: `a${i}`, activity_type: 'running' }));
let calls = 0;
let failPage: number | null = null;
function activities() {
  let ordered = false;
  const b: Record<string, unknown> = {};
  for (const k of ['select', 'in', 'gte', 'eq']) b[k] = () => b;
  b.order = () => { ordered = true; return b; };
  b.range = async (from: number, to: number) => {
    const page = calls++;
    if (failPage === page) return { data: null, error: { message: 'timeout' } };
    const shift = ordered ? 0 : (page * 737) % N; // an unordered read: a new rotation every request
    const rows = ALL.map((_, i) => ALL[(i + shift) % N]);
    return { data: rows.slice(from, to + 1), error: null };
  };
  return b;
}
function simple(data: unknown) {
  const b: Record<string, unknown> = {};
  for (const k of ['select', 'eq', 'in', 'order']) b[k] = () => b;
  b.then = (res: (v: unknown) => void) => res({ data, error: null });
  return b;
}
// These fixtures' athlete rows ignore the `approved = false` filter; nobody here is pending.
vi.mock('@/lib/auth/pending-athletes', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/pending-athletes')>()),
  pendingAthleteIds: async () => new Set<string>(),
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (t: string) => t === 'athlete_activities' ? activities()
      : t === 'athletes' ? simple(Array.from({ length: 10 }, (_, i) => ({ id: `a${i}` })))
      : simple([]),
  }),
}));

beforeEach(() => { calls = 0; failPage = null; vi.resetModules(); vi.spyOn(console, 'error').mockImplementation(() => {}); });

const get = async () => {
  const { GET } = await import('@/app/api/public/stats/route');
  return GET();
};

describe('public stats totals', () => {
  it('count every run of the season exactly once', async () => {
    const body = await (await get()).json();
    // Each run its own athlete here, so a run counted twice and one never counted show up.
    expect(body.athletes).toBe(N);
    expect(body.workouts).toBe(N);
  });
  it('a page that fails is not served (or cached) as the season', async () => {
    failPage = 1;
    const r = await get();
    expect(r.headers.get('Cache-Control')).toBe('no-store');
    expect((await r.json()).workouts).not.toBe(1000);
  });
});
