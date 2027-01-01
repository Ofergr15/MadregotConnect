import { beforeEach, describe, expect, it, vi } from 'vitest';

// The share sheet's hidden pace on one run, in the records of GET /api/athletes/[id]/stats. Synthetic data only.
const ME = '11111111-1111-1111-1111-111111111111';
const MATE = { athleteId: '22222222-2222-2222-2222-222222222222', isStaff: false, isSuperUser: false, role: 'runner' };
let caller = MATE;
const year = new Date(Date.now() + 2 * 3_600_000).getUTCFullYear();
// The two 5K are older than the smallest cards (`?weeks=1&runs=1`), so there only the records carry them.
const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 19);
const acts = [
  { id: 'today', activity_name: 'easy', activity_type: 'running', start_time: day(1), distance: 8000, duration: 3000 },
  { id: 'fast', activity_name: '5K b', activity_type: 'running', start_time: day(200), distance: 5000, duration: 1200 },
  { id: 'slow', activity_name: '5K a', activity_type: 'running', start_time: day(210), distance: 5000, duration: 1300 },
];
let hiddenOn: Record<string, string[]> = {};
let feedFails = false;

vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
  mayActFor: (c: typeof caller, t: string) => c.isStaff || c.isSuperUser || c.athleteId === t,
}));
vi.mock('@/lib/athletes/test-accounts', () => ({ hiddenFromCaller: async () => false }));
vi.mock('@/lib/wellness/read', () => ({ readWellnessNights: async () => [] }));
vi.mock('@/lib/supabase/paginate', () => ({ fetchAllRows: async () => acts }));
vi.mock('@/lib/athletes/week-pref', () => ({ readWeekStartDay: async () => 1 }));
vi.mock('@/lib/prs/attach-laps', () => ({ loadPrLaps: async () => new Map(), applyPrLaps: (x: unknown) => x }));
vi.mock('@/lib/prs/overrides-store', () => ({ readPrOverrides: async () => [] }));
vi.mock('@/lib/supabase/server', () => {
  const feed = () => (feedFails ? { data: null, error: { code: '57014' } }
    : { data: Object.entries(hiddenOn).map(([activity_id, hiddenFields]) => ({ activity_id, payload: { hiddenFields } })), error: null });
  const mk = (table: string): unknown => new Proxy({}, {
    get: (_t, k) => (k === 'then'
      ? (r: (v: unknown) => void) => r(table === 'athletes' ? { data: { default_hidden_fields: [] }, error: null } : table === 'feed_items' ? feed() : { data: [], error: null })
      : () => mk(table)),
  });
  return { createServerClient: () => ({ from: (t: string) => mk(t) }) };
});

const { GET } = await import('@/app/api/athletes/[id]/stats/route');
type Pr = { key: string; seconds: number | null; activityId: string | null };
const get = async (qs = '') => {
  const b = await (await GET(new Request(`https://x.test/api/athletes/${ME}/stats${qs}`), { params: Promise.resolve({ id: ME }) })).json();
  return { b, five: (b.prs as Pr[]).find((p) => p.key === '5k')!, history: (b.prHistory['5k'] as Array<{ seconds: number }>).map((x) => x.seconds) };
};

beforeEach(() => { caller = MATE; hiddenOn = {}; feedFails = false; });

// Owner decision 31.12.2026: pace can no longer be hidden on one run. A stored 'pace' in hiddenFields is ignored, so the records show.
describe('stats: the records of a runner with a stored pace on one run (ignored)', () => {
  it('it holds the record: time, date and run all show', async () => {
    hiddenOn = { fast: ['pace'] };
    const { b, five, history } = await get('?weeks=1&runs=1');
    expect(five).toMatchObject({ seconds: 1200, activityId: 'fast' });
    expect(five).not.toHaveProperty('paceHidden');
    expect(history).toEqual([1300, 1200]);
    expect(b.prsPaceHidden).toBeUndefined();
  });

  it('it is an older break: the history and the record stay', async () => {
    hiddenOn = { slow: ['pace'] };
    const { five, history } = await get();
    expect(five).toMatchObject({ seconds: 1200, activityId: 'fast' });
    expect(history).toEqual([1300, 1200]);
  });

  it('nothing hidden: as before', async () => {
    const { b, five, history } = await get();
    expect(five.seconds).toBe(1200);
    expect(history).toEqual([1300, 1200]);
    if (acts[1].start_time.startsWith(String(year))) expect(b.prYearBests['5k']).toBe(1200);
  });

  it('what is hidden was not read: pace is no longer in the fail-closed set, so the time shows', async () => {
    feedFails = true;
    expect((await get()).five.seconds).toBe(1200);
  });

  it('the runner, staff and ?as=member all see the time', async () => {
    hiddenOn = { fast: ['pace'] };
    for (const c of [{ ...MATE, athleteId: ME }, { ...MATE, athleteId: 'staff', isStaff: true }]) {
      caller = c;
      expect((await get()).five.seconds).toBe(1200);
    }
    caller = { ...MATE, athleteId: ME };
    expect((await get('?as=member')).five.seconds).toBe(1200);
  });
});
