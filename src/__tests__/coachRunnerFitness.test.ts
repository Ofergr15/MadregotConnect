import { describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { laneThresholdFor, shapeRunnerFitness } from '@/lib/coach/runner-fitness';
import { DEFAULT_LANE_GOAL_SEC, referenceFromGoal } from '@/lib/academy/senior-pick';
import { buildLoadPayload } from '@/lib/academy/load-payload';
import { clubRunnerLoads, LANE_BASIS_DATE } from '@/lib/academy/load-server';

/**
 * TP §2 rank 7 — fitness / fatigue / form for club runners: the lane threshold (pure), the
 * card's shape (pure), the read-only loads (in-memory PostgREST), and the route's gate,
 * flag and scope.
 */

const A = 'aaaaaaaa-0000-4000-8000-000000000001';

describe('laneThresholdFor', () => {
  it('a lane pack without a goal in its name reads the lane default goal', () => {
    expect(laneThresholdFor('Group 2')).toEqual({ lane: 2, thresholdSec: referenceFromGoal(DEFAULT_LANE_GOAL_SEC[2]) });
  });
  it('a goal in the pack name wins over the default', () => {
    const t = laneThresholdFor('Group 1 - SUB 2:40');
    expect(t).toEqual({ lane: 1, thresholdSec: referenceFromGoal(2 * 3600 + 40 * 60) });
  });
  it('no lane, no threshold', () => {
    expect(laneThresholdFor(null)).toBeNull();
    expect(laneThresholdFor('Walkers')).toBeNull();
  });
  it('is a plausible threshold pace (sec/km)', () => {
    const t = laneThresholdFor('Group 3')!;
    expect(t.thresholdSec).toBeGreaterThan(180);
    expect(t.thresholdSec).toBeLessThan(300);
  });
});

describe('shapeRunnerFitness', () => {
  const payload = buildLoadPayload({ rows: [], tests: [{ date: LANE_BASIS_DATE, thresholdSec: 230 }], today: '2026-12-21', range: '3m' });
  it('the lane basis never reports the stand-in date as a test', () => {
    const out = shapeRunnerFitness(A, payload, 'lane', { lane: 1, thresholdSec: 230 });
    expect(out.basis).toEqual({ kind: 'lane', thresholdSec: 230, lane: 1 });
    expect(JSON.stringify(out)).not.toContain(LANE_BASIS_DATE);
  });
  it('no runs yet is learning, never a 0', () => {
    const out = shapeRunnerFitness(A, payload, 'none', null);
    expect(out.basis).toEqual({ kind: 'none' });
    expect(out.status.kind).toBe('learning');
    expect(out.today).toBeNull();
  });
  it('a test basis carries the test', () => {
    const p = buildLoadPayload({ rows: [], tests: [{ date: '2026-10-01', thresholdSec: 250 }], today: '2026-12-21', range: '6w' });
    expect(shapeRunnerFitness(A, p, 'test', null).basis).toEqual({ kind: 'test', thresholdSec: 250, testDate: '2026-10-01' });
  });
});

// ── The loads (read-only) ────────────────────────────────────────────────────

const SCHEMA = {
  athlete_activities: ['id', 'athlete_id', 'start_time', 'activity_type', 'distance', 'duration', 'moving_duration', 'average_hr', 'max_hr', 'laps', 'splits', 'source'],
  athlete_wellness: ['athlete_id', 'date', 'resting_hr'],
  academy_tests: ['athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'excluded_reason', 'status'],
};

describe('clubRunnerLoads', () => {
  const day = (n: number) => `2026-12-${String(n).padStart(2, '0')}`;
  const run = (n: number) => ({
    id: `r${n}`, athlete_id: A, start_time: `${day(n)}T05:00:00Z`, activity_type: 'running', distance: 10000, duration: 2700,
    moving_duration: 2700, average_hr: null, max_hr: null, laps: null, splits: null, source: 'garmin',
  });

  it('no test: prices every run with the lane T, writes nothing', async () => {
    const mem = createMemoryDb({ schema: SCHEMA });
    mem.tables.athlete_activities.push(run(1), run(3), run(5));
    const out = await clubRunnerLoads(mem.client, A, { since: '2025-11-01', today: '2026-12-21', laneThresholdSec: 230 });
    expect(out.basis).toBe('lane');
    expect(out.tests).toEqual([{ date: LANE_BASIS_DATE, thresholdSec: 230 }]);
    expect(out.rows).toHaveLength(3);
    expect(out.rows.every((r) => r.load != null && r.load > 0)).toBe(true);
    expect(mem.log.filter((q) => q.op !== 'select')).toEqual([]);
  });

  it('no test and no lane: no T, and nothing written', async () => {
    const mem = createMemoryDb({ schema: SCHEMA });
    mem.tables.athlete_activities.push(run(1));
    const out = await clubRunnerLoads(mem.client, A, { since: '2025-11-01', today: '2026-12-21', laneThresholdSec: null });
    expect(out.basis).toBe('none');
    expect(out.tests).toEqual([]);
    expect(out.rows.every((r) => r.source !== 'pace' && r.source !== 'pace_avg')).toBe(true);
    expect(mem.log.filter((q) => q.op !== 'select')).toEqual([]);
  });

  it('a slower lane T prices the same run lower', async () => {
    const mem = createMemoryDb({ schema: SCHEMA });
    mem.tables.athlete_activities.push(run(1));
    const fast = await clubRunnerLoads(mem.client, A, { since: '2025-11-01', today: '2026-12-21', laneThresholdSec: 220 });
    const slow = await clubRunnerLoads(mem.client, A, { since: '2025-11-01', today: '2026-12-21', laneThresholdSec: 260 });
    expect(slow.rows[0].load!).toBeGreaterThan(fast.rows[0].load!);
  });
});

// ── The route ────────────────────────────────────────────────────────────────

describe('GET /api/coach/athlete/[id]/fitness', () => {
  it('gates, flags, scopes and reads only the club', async () => {
    vi.resetModules();
    const state = { denied: null as Response | null, flag: true, scope: new Set([A]) as Set<string> | null };
    const mem = createMemoryDb({ schema: { athletes: ['id', 'coach_id', 'group_id'], groups: ['id', 'name'] } });
    const { COACH_ID } = await import('@/lib/constants');
    mem.tables.athletes.push({ id: A, coach_id: COACH_ID, group_id: 'g1' }, { id: 'other-club', coach_id: 'x', group_id: null });
    mem.tables.groups.push({ id: 'g1', name: 'Group 1' });
    const loads = vi.fn(async () => ({ rows: [], tests: [], basis: 'lane' as const, pending: 0 }));
    vi.doMock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
    vi.doMock('@/lib/auth/self-or-staff', () => ({
      requireStaffCaller: async () => ({ denied: state.denied, caller: { athleteId: 'coach-1', isStaff: true, isSuperUser: false, role: 'academy_coach', roles: [] } }),
    }));
    vi.doMock('@/lib/features/server', () => ({ isFeatureEnabled: async (k: string) => k === 'coach_runner_fitness' && state.flag }));
    vi.doMock('@/lib/academy/staff-scope', () => ({ staffAthleteScope: async () => state.scope }));
    vi.doMock('@/lib/academy/data-feed-server', () => ({ loadAthleteFeeds: async () => ({ run: null }) }));
    vi.doMock('@/lib/academy/load-server', () => ({ BACKFILL_DAYS: 400, clubRunnerLoads: loads }));
    const { GET } = await import('@/app/api/coach/athlete/[id]/fitness/route');
    const call = (id: string, q = '') => GET(new Request(`https://x.test/api/coach/athlete/${id}/fitness${q}`), { params: Promise.resolve({ id }) });

    state.denied = new Response('no', { status: 403 });
    expect((await call(A)).status).toBe(403);
    state.denied = null;

    state.flag = false;
    expect((await call(A)).status).toBe(404);
    state.flag = true;

    expect((await call(A, '?range=race')).status).toBe(400);
    expect((await call('a;b')).status).toBe(400);

    // Outside the caller's scope: the same 404 as an unknown id, and nothing priced.
    expect((await call('aaaaaaaa-0000-4000-8000-000000000009')).status).toBe(404);
    expect(loads).not.toHaveBeenCalled();

    const ok = await call(A, '?range=6w');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('private, no-store');
    const body = await ok.json();
    const lane = laneThresholdFor('Group 1')!;
    expect(body).toMatchObject({ athleteId: A, range: '6w', basis: { kind: 'lane', lane: 1, thresholdSec: lane.thresholdSec } });
    expect(loads).toHaveBeenCalledWith(expect.anything(), A, expect.objectContaining({ laneThresholdSec: lane.thresholdSec }));

    // Club staff (scope null) still never reads another club's runner.
    state.scope = null;
    expect((await call('other-club')).status).toBe(404);
  });
});
