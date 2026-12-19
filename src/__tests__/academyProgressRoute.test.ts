import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * GET /api/academy/progress (Q-167 part 1). The real gate runs — requireCallerForAthlete
 * (mayActFor) then mayCoach for anyone but the trainee; only the session, the pairing
 * lookup and the reads are faked.
 */
let user: any = null;
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => (user ? { ok: true, user } : { ok: false, status: 401, error: 'no session' }),
  authError: () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));

// t1 is coached by c1; c2 is staff but not t1's coach; m1 manages the academy.
const pairs: Record<string, string[]> = { t1: ['c1'] };
vi.mock('@/lib/academy/pairing-server', () => ({
  mayCoach: async (c: any, id: string) =>
    c.athleteId === id || (c.roles ?? []).includes('academy_manager') || (pairs[id] ?? []).includes(c.athleteId),
}));

const history = vi.fn(async (_o: any) => [
  { weekStart: '2026-12-06', plannedCount: 4, completedCount: 3, plannedM: 50_000, ranM: 47_000 },
  { weekStart: '2026-12-13', plannedCount: 4, completedCount: 4, plannedM: 40_000, ranM: 20_000 },
]);
vi.mock('@/lib/academy/report', async (orig) => ({ ...(await orig<any>()), computeAthleteWeekHistory: (o: any) => history(o) }));
const volume = vi.fn(async (_s: any, _o: any) => ({
  weeks: ['2026-12-07', '2026-12-14'],
  byAthlete: new Map([['t1', [
    { weekStart: '2026-12-07', meters: 47_240, runs: 4, seconds: 0, climbM: 0 },
    { weekStart: '2026-12-14', meters: 12_000, runs: 1, seconds: 0, climbM: 0 },
  ]]]),
}));
vi.mock('@/lib/athletes/weekly-volume', () => ({ fetchWeeklyVolume: (s: any, o: any) => volume(s, o) }));
vi.mock('@/lib/academy/me-reads', () => ({ loadJourneyActivities: async () => ({ runs: 112, meters: 1_210_440, longest: 21_100 }) }));

let athleteRow: any = { id: 't1', is_academy: true, academy_joined_on: '2026-07-01' };
const tables: Record<string, any[]> = {
  benchmark_results: [
    { recorded_on: '2026-10-25', test_name: '2000', time_seconds: '461', status: 'approved' },
    { recorded_on: '2026-11-25', test_name: '2000', time_seconds: '455', status: 'pending' },
  ],
  academy_tests: [{ test_date: '2026-10-20', duration_sec: 1800, distance_m: 6000, protocol: '30min', status: 'approved' }],
};
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const q: any = {
        select: () => q, eq: () => q, in: () => q, order: () => q, limit: () => q, gte: () => q,
        maybeSingle: async () => ({ data: table === 'athletes' ? athleteRow : null, error: null }),
        then: (ok: any, bad: any) => Promise.resolve({ data: tables[table] ?? [], error: null }).then(ok, bad),
      };
      return q;
    },
  }),
}));

const trainee = { email: 't@x', isSuperUser: false, canApprove: false, isStaff: false, athleteId: 't1', role: 'runner', isCoreRunner: false };
const other = { ...trainee, athleteId: 't2' };
const coach = { ...trainee, athleteId: 'c1', role: 'academy_coach', isStaff: true };
const strangerCoach = { ...coach, athleteId: 'c2' };
const manager = { ...coach, athleteId: 'm1', roles: ['academy_coach', 'academy_manager'] };

const req = (url: string) => new Request(`http://x${url}`, { headers: { authorization: 'Bearer t' } });
const { GET } = await import('@/app/api/academy/progress/route');

beforeEach(() => {
  user = null; history.mockClear(); volume.mockClear();
  athleteRow = { id: 't1', is_academy: true, academy_joined_on: '2026-07-01' };
});

describe('GET /api/academy/progress — gate', () => {
  it('unauthenticated is refused', async () => {
    expect((await GET(req('/api/academy/progress?athleteId=t1'))).status).toBe(401);
  });
  it('the trainee may read their own', async () => {
    user = trainee;
    const r = await GET(req('/api/academy/progress?athleteId=t1'));
    expect(r.status).toBe(200);
    expect((await r.json()).isMember).toBe(true);
  });
  it('another member is refused (mayActFor), and reads nothing', async () => {
    user = other;
    expect((await GET(req('/api/academy/progress?athleteId=t1'))).status).toBe(403);
    expect(history).not.toHaveBeenCalled();
  });
  it('a member without athleteId is refused, not shown everyone', async () => {
    user = trainee;
    expect((await GET(req('/api/academy/progress'))).status).toBe(403);
  });
  it('their coach is allowed (staff via mayActFor, paired via mayCoach)', async () => {
    user = coach;
    expect((await GET(req('/api/academy/progress?athleteId=t1'))).status).toBe(200);
  });
  it('the manager is allowed', async () => {
    user = manager;
    expect((await GET(req('/api/academy/progress?athleteId=t1'))).status).toBe(200);
  });
  it('a staff account who is not their coach is refused', async () => {
    user = strangerCoach;
    expect((await GET(req('/api/academy/progress?athleteId=t1'))).status).toBe(403);
    expect(history).not.toHaveBeenCalled();
  });
  it('staff without athleteId get 400, not a club-wide read', async () => {
    user = coach;
    expect((await GET(req('/api/academy/progress'))).status).toBe(400);
  });
});

describe('GET /api/academy/progress — body', () => {
  it('answers exactly the listed fields', async () => {
    user = trainee;
    const body = await (await GET(req('/api/academy/progress?athleteId=t1'))).json();
    expect(Object.keys(body).sort()).toEqual(['athleteId', 'benchmarks', 'isMember', 'sinceJoined', 'weeklyKm', 'zonesFrom']);
    // Approved board rows only — the pending one stays out.
    expect(body.benchmarks).toEqual([{ date: '2026-10-25', test: '2000', seconds: 461 }]);
    expect(body.zonesFrom).toEqual({ date: '2026-10-20', test: '30min' });
    // Activity week (Monday) km against the plan week (Sunday) that maps onto it.
    expect(body.weeklyKm).toEqual([
      { weekStart: '2026-12-07', km: 47.2, plannedKm: 50 },
      { weekStart: '2026-12-14', km: 12, plannedKm: 40 },
    ]);
    expect(body.sinceJoined).toEqual({ joinedOn: '2026-07-01', runs: 112, km: 1210.4, planPct: 88 });
  });
  it('weeks defaults to 12 and is capped at 52', async () => {
    user = trainee;
    await GET(req('/api/academy/progress?athleteId=t1'));
    expect(volume.mock.calls[0][1].weeks).toBe(12);
    await GET(req('/api/academy/progress?athleteId=t1&weeks=500'));
    expect(volume.mock.calls[1][1].weeks).toBe(52);
  });
  it('a club runner outside the academy reads as not a member, with no numbers', async () => {
    user = trainee; athleteRow = { id: 't1', is_academy: false };
    expect(await (await GET(req('/api/academy/progress?athleteId=t1'))).json()).toEqual({ athleteId: 't1', isMember: false });
  });
});
