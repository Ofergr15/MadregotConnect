import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectIosContract } from './helpers/ios-contract';

/**
 * Round 16 (native Profile + Club/records screens, infra first): the real GET handlers
 * those two screens call, run against docs/contracts/ios-routes.json. Only the edges are
 * mocked — the verified caller, the flag read, the stored club-records snapshot and the
 * tables — so a field the handler stops sending, renames or turns null fails here.
 * Synthetic names and times only.
 *
 * Also covered elsewhere: club.records.podium (recordsPodium), activities.list
 * (activitiesIncludePlan), groups (groupsCacheEmails), athletes.stats (statsAsMember),
 * records.champions (championsMonthParam).
 */

const ME = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const HIDER = '44444444-4444-4444-8444-444444444444';
const OUT = '55555555-5555-4555-8555-555555555555';

const h = vi.hoisted(() => ({ recordsTab: true, tables: {} as Record<string, unknown[]> }));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      let span: [number, number] | null = null;
      const rows = () => h.tables[table] ?? [];
      const c: any = {};
      for (const m of ['select', 'eq', 'neq', 'is', 'in', 'not', 'or', 'gte', 'lte', 'lt', 'gt', 'order', 'limit', 'returns', 'contains']) c[m] = () => c;
      c.range = (from: number, to: number) => { span = [from, to]; return c; };
      c.maybeSingle = async () => ({ data: rows()[0] ?? null, error: null });
      c.single = c.maybeSingle;
      c.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
        Promise.resolve({ data: span ? rows().slice(span[0], span[1] + 1) : rows(), error: null }).then(ok, bad);
      return c;
    },
    // weekly_volume_buckets not there → fetchWeeklyVolume's paged fallback (the reference path).
    rpc: async () => ({ data: null, error: { code: 'PGRST202', message: 'no function' } }),
  }),
}));
const caller = { athleteId: ME, isStaff: false, isSuperUser: false, role: 'runner' };
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
  requireCallerForAthlete: async () => ({ denied: null, caller }),
}));
// The table mock ignores .eq('approved', false), so pendingAthleteIds would call every row pending
// and callerVisibility (main #481) would drop them from b2000; nobody here is pending.
vi.mock('@/lib/auth/pending-athletes', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/pending-athletes')>()),
  pendingAthleteIds: async () => new Set<string>(),
  isPendingAthlete: async () => false,
}));
vi.mock('@/lib/features/server', async (orig) => ({
  ...(await orig<object>()),
  isFeatureEnabled: async (key: string) => (key === 'records_tab' ? h.recordsTab : false),
}));

const entry = (athleteId: string, name: string, seconds: number, date: string | null, o: Record<string, unknown> = {}) => ({
  athleteId, name, groupId: 'g1', gender: 'male', seconds, date, activityId: `run-${athleteId}`, activityName: 'ריצה',
  fromSegment: false, source: 'auto', note: null, ...o,
});
const SNAPSHOT = {
  computedAt: '2026-11-29T06:00:00Z',
  athleteCount: 5,
  buckets: [
    { key: '5k', label: '5K', meters: 5000, entries: [
      entry(HIDER, 'Hider', 1100, '2026-09-01'),
      entry(ME, 'Me', 1200, '2026-10-01'),
      entry(B, 'Bee', 1200, null, { source: 'manual', activityId: null, activityName: null, note: 'race' }),
      entry(C, 'Cee', 1300, '2026-08-01', { gender: 'female' }),
      entry(OUT, 'Out', 1000, '2026-08-01'),
    ] },
    { key: '10k', label: '10K', meters: 10000, entries: [entry(ME, 'Me', 2500, '2026-07-01')] },
    { key: 'hm', label: 'Half Marathon', meters: 21097, entries: [] },
    { key: 'fm', label: 'Marathon', meters: 42195, entries: [] },
  ],
  breaks: {
    '5k': {
      [ME]: [{ date: '2026-03-01', seconds: 1300, activityId: 'r0', activityName: null }, { date: '2026-10-01', seconds: 1200, activityId: `run-${ME}`, activityName: 'ריצה' }],
      [C]: [{ date: '2026-08-01', seconds: 1300, activityId: `run-${C}`, activityName: null }],
    },
  },
};
vi.mock('@/lib/prs/club-records-store', async (orig) => ({
  ...(await orig<object>()),
  getClubRecords: async () => ({ snapshot: SNAPSHOT, recomputed: false }),
  readClubRecords: async () => SNAPSHOT,
}));

const athlete = (id: string, name: string, o: Record<string, unknown> = {}) => ({
  id, name, avatar_url: null, group_id: 'g1', gender: 'male', birth_date: '1988-05-01', default_hidden_fields: [],
  groups: { name: 'Group 1' }, leaderboard_opt_out: false, squad_compare: true, week_start_day: 1, active_shoe_id: 's1', ...o,
});
const run = (id: string, athleteId: string, start: string, distance: number, duration: number, o: Record<string, unknown> = {}) => ({
  id, athlete_id: athleteId, activity_name: 'ריצה', activity_type: 'running', start_time: start, distance, duration,
  moving_duration: duration, average_pace: duration / (distance / 1000), average_hr: 150, elevation_gain: 40, shoe_id: 's1', source: 'garmin', ...o,
});
const isoDaysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

function seed() {
  h.tables = {
    athletes: [
      athlete(ME, 'Me'), athlete(B, 'Bee'), athlete(C, 'Cee', { gender: 'female', squad_compare: false }),
      athlete(HIDER, 'Hider', { default_hidden_fields: ['pace'] }), athlete(OUT, 'Out', { leaderboard_opt_out: true }),
    ],
    athlete_activities: [
      run('a1', ME, `${isoDaysAgo(1)}T06:30:00`, 5010, 1250),
      run('a2', ME, `${isoDaysAgo(3)}T06:30:00`, 10020, 2600),
      run('a3', B, `${isoDaysAgo(2)}T18:00:00`, 8000, 2700),
      run('a4', ME, `${isoDaysAgo(40)}T06:30:00`, 21150, 6000, { average_hr: null, elevation_gain: null }),
    ],
    shoes: [
      { id: 's1', athlete_id: ME, name: 'Pegasus (synthetic)', distance_limit_km: 700, alert_before_km: 50, retired: false, created_at: '2026-01-01' },
      { id: 's2', athlete_id: ME, name: 'Old pair', distance_limit_km: null, alert_before_km: 0, retired: true, created_at: '2025-01-01' },
    ],
    benchmark_results: [{ athlete_id: ME, time_seconds: 455, test_name: '2000m', recorded_on: '2026-06-01' }, { athlete_id: B, time_seconds: 455, test_name: '2000m', recorded_on: null }],
    race_results: [{ activity_id: `run-${ME}` }],
  };
}

const req = (path: string) => new Request(`http://x${path}`, { headers: { authorization: 'Bearer t' } });
const ok = async (res: Response) => {
  expect(res.status).toBe(200);
  return res.json();
};

describe('profile reads fit the iOS contract', () => {
  beforeEach(() => { seed(); h.recordsTab = true; });

  it('GET /api/athletes/volume-history (granularity=week&weeks=52)', async () => {
    const { GET } = await import('@/app/api/athletes/volume-history/route');
    const body = await ok(await GET(req(`/api/athletes/volume-history?athleteId=${ME}&granularity=week&weeks=52`) as never));
    expect(body.series).toHaveLength(52);
    expect(body.series.some((w: { km: number }) => w.km > 0)).toBe(true);
    expectIosContract('athletes.volume-history', body);
  });

  it('GET /api/athletes/heatmap', async () => {
    const { GET } = await import('@/app/api/athletes/heatmap/route');
    const body = await ok(await GET(req(`/api/athletes/heatmap?athleteId=${ME}`)));
    expect(body.days.length).toBeGreaterThan(0);
    expectIosContract('athletes.heatmap', body);
  });

  it('GET /api/athletes/prs — a distance with no best is sent as seconds: null', async () => {
    const { GET } = await import('@/app/api/athletes/prs/route');
    const body = await ok(await GET(req(`/api/athletes/prs?athleteId=${ME}`)));
    const byKey = Object.fromEntries(body.distanceBests.map((b: { key: string }) => [b.key, b]));
    expect(byKey['5k'].seconds).toBeGreaterThan(0);
    expect(byKey.fm.seconds).toBeNull();
    expectIosContract('athletes.prs', body);
  });

  it('GET /api/shoes — a tracked and an untracked (null limit) pair', async () => {
    const { GET } = await import('@/app/api/shoes/route');
    const body = await ok(await GET(req(`/api/shoes?athleteId=${ME}`)));
    expect(body.shoes.map((s: { id: string; isActive: boolean }) => [s.id, s.isActive])).toEqual([['s1', true], ['s2', false]]);
    expectIosContract('shoes.list', body);
  });
});

describe('club / records reads fit the iOS contract', () => {
  beforeEach(() => { seed(); h.recordsTab = true; });

  it('GET /api/club/records — tied ranks, a pace-hider row, history, b2000', async () => {
    const { GET } = await import('@/app/api/club/records/route');
    const body = await ok(await GET(req('/api/club/records')));
    expect(body.tables['5k'].map((r: { athleteId: string; rank: number | null }) => [r.athleteId, r.rank]))
      .toEqual([[ME, 1], [B, 1], [C, 3], [HIDER, null]]);
    expect(body.b2000.map((r: { rank: number }) => r.rank)).toEqual([1, 1]);
    expect(JSON.stringify(body)).not.toContain(OUT);
    expectIosContract('club.records', body);
  });

  it('GET /api/club/records?sex=f&races=1 — a filtered, possibly empty table', async () => {
    const { GET } = await import('@/app/api/club/records/route');
    expectIosContract('club.records', await ok(await GET(req('/api/club/records?sex=f&races=1'))));
  });

  it('GET /api/club/records/podium — the same order and places as the table', async () => {
    const { GET } = await import('@/app/api/club/records/podium/route');
    const body = await ok(await GET(req('/api/club/records/podium')));
    expect(body.podiums['5k'].rows.map((r: { athleteId: string; place: number; tied: boolean }) => [r.athleteId, r.place, r.tied]))
      .toEqual([[ME, 1, true], [B, 1, true], [C, 3, false]]);
    expect(body.podiums.hm.rows).toEqual([]);
    expectIosContract('club.records.podium', body);
  });

  it('GET /api/records/weekly — week (km + time) and month', async () => {
    const { GET } = await import('@/app/api/records/weekly/route');
    for (const qs of ['', '?metric=time', '?group=1', '?weekOffset=-1']) {
      const body = await ok(await GET(req(`/api/records/weekly${qs}`)));
      expect(body.enabled).toBe(true);
      expect(body.dayKm).toHaveLength(7);
      expectIosContract('records.weekly', body);
    }
    const month = await ok(await GET(req('/api/records/weekly?period=month')));
    expect(month.weekStart).toBeNull();
    expectIosContract('records.weekly', month);
  });

  it('GET /api/records/progress — with the squad median (opted in)', async () => {
    const { GET } = await import('@/app/api/records/progress/route');
    const body = await ok(await GET(req('/api/records/progress?distance=5k')));
    expect(body.squad).not.toBeNull();
    expect(body.mine.map((m: { key: string }) => m.key)).toContain('b2000');
    expectIosContract('records.progress', body);
  });

  it('GET /api/records/champions', async () => {
    const { GET } = await import('@/app/api/records/champions/route');
    expectIosContract('records.champions', await ok(await GET(req('/api/records/champions'))));
  });

  it('records_tab off → { enabled: false } fits weekly, progress and champions', async () => {
    h.recordsTab = false;
    const routes = [
      ['records.weekly', (await import('@/app/api/records/weekly/route')).GET, '/api/records/weekly'],
      ['records.progress', (await import('@/app/api/records/progress/route')).GET, '/api/records/progress?distance=5k'],
      ['records.champions', (await import('@/app/api/records/champions/route')).GET, '/api/records/champions'],
    ] as const;
    for (const [id, GET, path] of routes) {
      const body = await ok(await GET(req(path)));
      expect(body).toEqual({ enabled: false });
      expectIosContract(id, body);
    }
  });
});
