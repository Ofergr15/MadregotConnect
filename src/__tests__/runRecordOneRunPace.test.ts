import { beforeEach, describe, expect, it, vi } from 'vitest';

// The share sheet's hidden pace on one run, in GET /api/athletes/[id]/records/run/[activityId]: the distance stays, the time goes.
// The runner and staff keep everything. Synthetic data only.
const ME = '11111111-1111-1111-1111-111111111111';
const MATE = { athleteId: '22222222-2222-2222-2222-222222222222', isStaff: false, isSuperUser: false, role: 'runner' };
let caller = MATE;
const acts = [
  { id: 'fast', activity_name: '5K', activity_type: 'running', start_time: '2026-11-08T07:00:00', distance: 5000, duration: 1200 },
  { id: 'slow', activity_name: '5K', activity_type: 'running', start_time: '2026-11-01T07:00:00', distance: 5000, duration: 1300 },
];
let hiddenOn: Record<string, string[]> = {};
let feedFails = false;

vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
  mayActFor: (c: typeof caller, t: string) => c.isStaff || c.isSuperUser || c.athleteId === t,
}));
vi.mock('@/lib/athletes/test-accounts', () => ({ hiddenFromCaller: async () => false }));
vi.mock('@/lib/supabase/paginate', () => ({ fetchAllRows: async () => acts }));
vi.mock('@/lib/prs/attach-laps', () => ({ attachLapsForPrs: async (_d: unknown, _i: unknown, x: unknown) => x }));
vi.mock('@/lib/prs/overrides-store', () => ({ readPrOverrides: async () => [] }));
vi.mock('@/lib/supabase/server', () => {
  const mk = (table: string, eq: Record<string, unknown> = {}): unknown => new Proxy({}, {
    get: (_t, k) => {
      if (k === 'eq') return (c: string, v: unknown) => mk(table, { ...eq, [c]: v });
      if (k !== 'then') return () => mk(table, eq);
      const feed = feedFails ? { data: null, error: { code: '57014' } }
        : { data: eq.activity_id ? [{ payload: { hiddenFields: hiddenOn[String(eq.activity_id)] ?? [] } }] : [], error: null };
      return (r: (v: unknown) => void) => r(table === 'athletes' ? { data: { default_hidden_fields: [] }, error: null } : table === 'feed_items' ? feed : { data: [], error: null });
    },
  });
  return { createServerClient: () => ({ from: (t: string) => mk(t) }) };
});

const { GET } = await import('@/app/api/athletes/[id]/records/run/[activityId]/route');
const get = async (activityId = 'fast') =>
  (await GET(new Request(`https://x.test/api/athletes/${ME}/records/run/${activityId}`), { params: Promise.resolve({ id: ME, activityId }) })).json();

beforeEach(() => { caller = MATE; hiddenOn = {}; feedFails = false; });

describe('records/run: pace hidden on one run', () => {
  // Owner decision 31.12.2026: pace can no longer be hidden on one run. A stored 'pace' is ignored; the time shows.
  it('a stored pace on the run is ignored: a teammate gets the time (record times still follow the default list)', async () => {
    hiddenOn = { fast: ['pace'] };
    const b = await get();
    expect(b.paceHidden).toBeUndefined();
    expect(b.records[0]).toMatchObject({ seconds: 1200, current: true, instead: { seconds: 1300, activityId: 'slow' } });
  });

  it('a stored pace on the record it stands before is ignored too', async () => {
    hiddenOn = { slow: ['pace'] };
    expect((await get()).records[0]).toMatchObject({ seconds: 1200, instead: { seconds: 1300 } });
  });

  it('nothing hidden, or another detail hidden: as before', async () => {
    const others: Array<Record<string, string[]>> = [{}, { fast: ['calories'], slow: ['heart_rate'] }];
    for (const h of others) {
      hiddenOn = h;
      expect((await get()).records[0]).toMatchObject({ seconds: 1200, instead: { seconds: 1300, activityId: 'slow' } });
    }
  });

  it('what is hidden was not read: pace is no longer part of the fail-closed set, so the time shows', async () => {
    feedFails = true;
    expect((await get()).records[0]).toMatchObject({ seconds: 1200 });
  });

  it('the runner and staff see the times', async () => {
    hiddenOn = { fast: ['pace'], slow: ['pace'] };
    for (const c of [{ ...MATE, athleteId: ME }, { ...MATE, athleteId: 'staff', isStaff: true }]) {
      caller = c;
      expect((await get()).records[0]).toMatchObject({ seconds: 1200, instead: { seconds: 1300 } });
    }
  });
});
