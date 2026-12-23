import { beforeEach, describe, expect, it, vi } from 'vitest';

// ROLE-AUDIT S2 on the profile (R21): a run its author marked "רק אני" is not LISTED on the
// teammate profile — /api/athletes/[id]/stats drops it from recentRuns, planWeek day runs,
// last7 day rows and prHistory, a record it holds loses the run's id and name — and
// /records/run/[activityId] answers 404 for it. The runner and staff see everything; every
// km / run total is unchanged (rows only). Synthetic data only.
const ME = '11111111-1111-1111-1111-111111111111';
const MATE = '22222222-2222-2222-2222-222222222222';
let caller = { athleteId: MATE, isStaff: false, isSuperUser: false, role: 'runner' };
const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 19);
const acts = [
  { id: 'priv', activity_name: 'ריצה פרטית', activity_type: 'running', start_time: iso(0), distance: 5000, duration: 1100 },
  { id: 'pub', activity_name: 'ריצה רגילה', activity_type: 'running', start_time: iso(1), distance: 5000, duration: 1300 },
];
let privateSet = new Set<string>(['priv']);

vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
  mayActFor: (c: typeof caller, t: string) => c.isStaff || c.isSuperUser || c.athleteId === t,
}));
vi.mock('@/lib/feed/private-run', () => ({
  privateActivityIds: async (_db: unknown, ids: string[]) => new Set(ids.filter((i) => privateSet.has(i))),
  runPrivateFromCaller: async (_db: unknown, c: typeof caller, activityId: string, ownerId: string) =>
    !(c.isStaff || c.isSuperUser || c.athleteId === ownerId) && privateSet.has(activityId),
}));
vi.mock('@/lib/athletes/test-accounts', () => ({ hiddenFromCaller: async () => false }));
vi.mock('@/lib/wellness/read', () => ({ readWellnessNights: async () => [] }));
vi.mock('@/lib/supabase/paginate', () => ({ fetchAllRows: async () => acts }));
vi.mock('@/lib/athletes/week-pref', () => ({ readWeekStartDay: async () => 1 }));
vi.mock('@/lib/prs/attach-laps', () => ({
  loadPrLaps: async () => new Map(), applyPrLaps: (x: unknown) => x, attachLapsForPrs: async (_d: unknown, _i: unknown, x: unknown) => x,
}));
vi.mock('@/lib/prs/overrides-store', () => ({ readPrOverrides: async () => [] }));
vi.mock('@/lib/supabase/server', () => {
  const mk = (table: string): any => new Proxy({}, {
    get: (_t, k) => (k === 'then'
      ? (r: (v: unknown) => void) => r(table === 'athletes' ? { data: { default_hidden_fields: [] }, error: null } : { data: [], error: null })
      : () => mk(table)),
  });
  return { createServerClient: () => ({ from: (t: string) => mk(t) }) };
});

const stats = (await import('@/app/api/athletes/[id]/stats/route')).GET;
const runRecords = (await import('@/app/api/athletes/[id]/records/run/[activityId]/route')).GET;

const getStats = async (qs = '') =>
  (await stats(new Request(`https://x.test/api/athletes/${ME}/stats${qs}`), { params: Promise.resolve({ id: ME }) } as never)).json();
const getRun = (activityId: string) =>
  runRecords(new Request(`https://x.test/api/athletes/${ME}/records/run/${activityId}`), { params: Promise.resolve({ id: ME, activityId }) } as never);
const ids = (b: any) => ({
  recent: b.recentRuns.map((r: any) => r.id),
  plan: [...b.planWeek.dayRuns, ...b.planWeek.lastDayRuns].flat().map((r: any) => r.id),
  last7: b.last7.days.flatMap((d: any) => d.activities.map((a: any) => a.id)),
  history: Object.values(b.prHistory).flat().map((h: any) => h.activityId),
  prs: b.prs.map((p: any) => p.activityId),
});

beforeEach(() => {
  caller = { athleteId: MATE, isStaff: false, isSuperUser: false, role: 'runner' };
  privateSet = new Set(['priv']);
});

describe('GET /api/athletes/[id]/stats — a teammate is not shown a "רק אני" run', () => {
  it('no row names the private run; the public one stays', async () => {
    const b = await getStats();
    const x = ids(b);
    for (const list of Object.values(x)) expect(list).not.toContain('priv');
    expect(x.recent).toContain('pub');
    expect(JSON.stringify(b)).not.toContain('ריצה פרטית');
  });

  it('a record the private run holds keeps its time, not the run', async () => {
    const b = await getStats();
    const fiveK = b.prs.find((p: any) => p.key === '5k');
    expect(fiveK.seconds).toBe(1100);
    expect(fiveK.activityId).toBeNull();
    expect(fiveK.activityName).toBeNull();
  });

  it('totals are unchanged (rows only)', async () => {
    const mate = await getStats();
    caller = { ...caller, athleteId: ME };
    const own = await getStats();
    expect(mate.totalKm).toBe(own.totalKm);
    expect(mate.totalRuns).toBe(own.totalRuns);
    expect(mate.yearKm).toBe(own.yearKm);
    expect(mate.thisWeek).toEqual(own.thisWeek);
  });

  it('the runner and staff still see it; ?as=member previews without it', async () => {
    for (const c of [{ athleteId: ME, isStaff: false }, { athleteId: 'staff', isStaff: true }]) {
      caller = { ...caller, ...c };
      expect(ids(await getStats()).recent).toContain('priv');
    }
    caller = { ...caller, athleteId: ME, isStaff: false };
    expect(ids(await getStats('?as=member')).recent).not.toContain('priv');
  });

  it('nothing private: the answer lists both runs', async () => {
    privateSet = new Set();
    expect(ids(await getStats()).recent).toEqual(expect.arrayContaining(['priv', 'pub']));
  });
});

describe('GET /api/athletes/[id]/records/run/[activityId] — by id', () => {
  it('404 for a teammate on the private run, 200 on the public one', async () => {
    expect((await getRun('priv')).status).toBe(404);
    expect((await getRun('pub')).status).toBe(200);
  });
  it('the runner and staff get it', async () => {
    for (const c of [{ athleteId: ME, isStaff: false }, { athleteId: 'staff', isStaff: true }]) {
      caller = { ...caller, ...c };
      expect((await getRun('priv')).status).toBe(200);
    }
  });
});
