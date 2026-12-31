import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { LOAD_VERSION } from '@/lib/academy/load';

/**
 * TP §2 rank 2 — lib/coach/workouts-table (against the in-memory PostgREST stand-in with
 * PostgREST's 1000-row cap on) and GET /api/coach/workouts (gate, flag, scope, query).
 * The plan verdict loader is stubbed: its grading is pinned by feedPlanVerdicts.test.ts;
 * here only WHICH runs reach it, and what comes back out, matter.
 */

const SCHEMA = {
  athletes: ['id', 'coach_id', 'name', 'avatar_url', 'group_id', 'is_academy', 'created_at', 'status', 'approved', 'role', 'availability', 'availability_set_by', 'availability_since', 'approved_at'],
  groups: ['id', 'name'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'moving_duration', 'average_pace', 'average_hr', 'activity_type', 'source', 'laps', 'splits'],
  feed_items: ['activity_id', 'payload'],
  activity_loads: ['activity_id', 'athlete_id', 'activity_date', 'load', 'source', 'threshold_sec', 'basis_test_date', 'formula_version', 'computed_at'],
  academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'excluded_reason', 'status'],
};

let mem = createMemoryDb({ schema: SCHEMA, maxRows: 1000 });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
const graded: string[][] = [];
let viewerSeen: unknown = null;
vi.mock('@/lib/feed/plan-verdicts', () => ({
  loadFeedPlanVerdicts: async (_db: unknown, rows: Array<{ id: string; distance: number }>, viewer: unknown) => {
    graded.push(rows.map((r) => r.id));
    viewerSeen = viewer;
    return new Map(rows.map((r) => [r.id, { activityId: r.id, score: Math.round(Number(r.distance) / 200) }]));
  },
}));

const { computeWorkoutsTable, parseWorkoutsQuery, sortWorkouts } = await import('@/lib/coach/workouts-table');

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'aaaaaaaa-0000-4000-8000-000000000002';
const C = 'aaaaaaaa-0000-4000-8000-000000000003';
const athlete = (id: string, over: Record<string, unknown> = {}) => ({
  id, coach_id: COACH_ID, name: `Runner ${id.slice(-1)}`, avatar_url: null, group_id: 'g1', is_academy: false,
  created_at: '2026-01-01T00:00:00Z', status: 'active', approved: true, role: 'athlete', availability: 'active', availability_set_by: null,
  ...over,
});
const run = (id: string, athleteId: string, iso: string, meters: number, over: Record<string, unknown> = {}) => ({
  id, athlete_id: athleteId, start_time: iso, distance: meters, duration: meters * 0.3, moving_duration: meters * 0.29,
  average_pace: 290, average_hr: 150, activity_type: 'running', source: 'garmin', laps: null, ...over,
});
const query = (over: Record<string, string> = {}) => {
  const q = parseWorkoutsQuery(new URLSearchParams({ from: '2026-12-10', to: '2026-12-16', ...over }), '2026-12-16');
  if ('error' in q) throw new Error(q.error);
  return q;
};

beforeEach(() => {
  mem = createMemoryDb({ schema: SCHEMA, maxRows: 1000 });
  mem.tables.groups.push({ id: 'g1', name: 'Group 1' }, { id: 'g2', name: 'Group 2' });
  graded.length = 0;
  viewerSeen = null;
});

describe('parseWorkoutsQuery', () => {
  it('defaults to the last 7 days, newest first, 50 a page', () => {
    expect(parseWorkoutsQuery(new URLSearchParams(), '2026-12-16')).toEqual({
      from: '2026-12-10', to: '2026-12-16', groupId: null, sort: 'date', dir: 'desc', page: 1, pageSize: 50,
    });
  });
  it('refuses a bad date, a reversed or too-long range, an unknown sort or dir', () => {
    const bad = (o: Record<string, string>) => 'error' in parseWorkoutsQuery(new URLSearchParams(o), '2026-12-16');
    expect(bad({ from: '10-12-2026' })).toBe(true);
    expect(bad({ from: '2026-12-16', to: '2026-12-10' })).toBe(true);
    expect(bad({ from: '2026-11-01', to: '2026-12-16' })).toBe(true);
    expect(bad({ sort: 'email' })).toBe(true);
    expect(bad({ dir: 'up' })).toBe(true);
    expect(bad({ pack: "g1' or 1=1" })).toBe(true);
    expect(bad({ from: '2026-11-16', to: '2026-12-16' })).toBe(false); // 31 days
  });
  it('caps the page size', () => {
    const q = parseWorkoutsQuery(new URLSearchParams({ pageSize: '5000', page: '-3' }), '2026-12-16');
    expect(q).toMatchObject({ pageSize: 200, page: 1 });
  });
});

describe('computeWorkoutsTable', () => {
  it('lists the runs in range of the runners in scope, and reads nobody else', async () => {
    mem.tables.athletes.push(athlete(A), athlete(B), athlete(C, { group_id: 'g2' }));
    mem.tables.athlete_activities.push(
      run('r1', A, '2026-12-15T05:00:00Z', 10000),
      run('r2', B, '2026-12-15T05:00:00Z', 8000),
      run('r3', A, '2026-12-01T05:00:00Z', 8000), // out of range
      run('r4', A, '2026-12-14T05:00:00Z', 20000, { activity_type: 'cycling' }), // not a run
      run('r5', A, '2026-12-10T00:30:00Z', 5000), // local wall clock: 00:30 on the first day, in range
      run('r6', A, '2026-12-09T23:30:00Z', 5000), // the evening before: out
    );
    const out = await computeWorkoutsTable(mem.client, query(), { scope: new Set([A]), viewerId: 'coach-1' });
    expect(out.rows.map((r) => r.activityId)).toEqual(['r1', 'r5']);
    expect(out.rows[0]).toMatchObject({ date: '2026-12-15', name: 'Runner 1', pack: expect.any(String), squad: 1, km: 10, timeSec: 2900, paceSec: 290, hr: 150, source: 'garmin', planPct: 50 });
    expect(out.rows[1].date).toBe('2026-12-10');
    expect(out.meta).toMatchObject({ total: 2, pages: 1 });
    expect(JSON.stringify(mem.log).includes(B)).toBe(false);
    expect(viewerSeen).toEqual({ athleteId: 'coach-1', isStaff: true });
  });

  it('reads past PostgREST\'s 1000 rows, and grades only the page', async () => {
    mem.tables.athletes.push(athlete(A), athlete(B));
    for (let i = 0; i < 1200; i++) {
      const who = i % 2 ? A : B;
      const minute = String(i % 60).padStart(2, '0');
      const hour = String(Math.floor(i / 60) % 24).padStart(2, '0');
      mem.tables.athlete_activities.push(run(`x${String(i).padStart(4, '0')}`, who, `2026-12-1${1 + (i % 5)}T${hour}:${minute}:00Z`, 5000 + i));
    }
    const out = await computeWorkoutsTable(mem.client, query({ pageSize: '100', page: '3' }), { scope: null, viewerId: null });
    expect(out.meta.total).toBeGreaterThan(1000);
    expect(out.meta.pages).toBe(Math.ceil(out.meta.total / 100));
    expect(out.rows).toHaveLength(100);
    expect(graded.flat()).toHaveLength(100);
    // A total order: walking every page gives every run once.
    const seen = new Set<string>();
    for (let p = 1; p <= out.meta.pages; p++) {
      const pg = await computeWorkoutsTable(mem.client, query({ pageSize: '200', page: String(p), sort: 'km' }), { scope: null, viewerId: null });
      for (const r of pg.rows) seen.add(r.activityId);
    }
    expect(seen.size).toBe(out.meta.total);
  });

  it('sorting by plan % grades the whole range, nulls last', async () => {
    mem.tables.athletes.push(athlete(A));
    mem.tables.athlete_activities.push(
      run('r1', A, '2026-12-11T05:00:00Z', 4000),
      run('r2', A, '2026-12-12T05:00:00Z', 16000),
      run('r3', A, '2026-12-13T05:00:00Z', 9000),
    );
    mem.tables.feed_items.push({ activity_id: 'r2', payload: { hiddenFields: ['heart_rate'] } }, { activity_id: 'r1', payload: { hiddenFields: ['pace'] } });
    const out = await computeWorkoutsTable(mem.client, query({ sort: 'plan', pageSize: '2' }), { scope: null, viewerId: null });
    expect(out.rows.map((r) => [r.activityId, r.planPct])).toEqual([['r2', 80], ['r3', 45]]);
    // r1 stored a pace (ignored since 31.12.2026): it is graded like the rest, and nothing is left ungraded.
    expect(graded.flat().sort()).toEqual(['r1', 'r2', 'r3']);
  });

  it('what the runner hid stays hidden (heart rate; a stored pace is ignored), and a failed read hides heart rate and the plan % for everyone', async () => {
    mem.tables.athletes.push(athlete(A));
    mem.tables.athlete_activities.push(run('r1', A, '2026-12-11T05:00:00Z', 4000), run('r2', A, '2026-12-12T05:00:00Z', 6000));
    mem.tables.feed_items.push({ activity_id: 'r1', payload: { hiddenFields: ['heart_rate'] } }, { activity_id: 'r2', payload: { hiddenFields: ['pace'] } });
    const out = await computeWorkoutsTable(mem.client, query({ sort: 'pace' }), { scope: null, viewerId: null });
    const byId = new Map(out.rows.map((r) => [r.activityId, r]));
    expect(byId.get('r1')).toMatchObject({ hr: null, paceSec: 290, planPct: 20 });
    expect(byId.get('r2')).toMatchObject({ hr: 150, paceSec: 290, planPct: 30 });
    expect(out.rows.map((r) => r.activityId)).toEqual(['r2', 'r1']); // sorted by pace, both 290: ties by newest first

    const { feed_items: _drop, ...noFeed } = SCHEMA;
    const rows = mem.tables;
    mem = createMemoryDb({ schema: noFeed, maxRows: 1000 });
    mem.tables.athletes.push(...rows.athletes);
    mem.tables.groups.push(...rows.groups);
    mem.tables.athlete_activities.push(...rows.athlete_activities);
    const failed = await computeWorkoutsTable(mem.client, query(), { scope: null, viewerId: null });
    expect(failed.rows.every((r) => r.hr === null)).toBe(true);
  });

  it('filters to one pack; an empty scope is an empty table', async () => {
    mem.tables.athletes.push(athlete(A), athlete(C, { group_id: 'g2' }));
    mem.tables.athlete_activities.push(run('r1', A, '2026-12-11T05:00:00Z', 4000), run('r2', C, '2026-12-11T05:00:00Z', 4000));
    const one = await computeWorkoutsTable(mem.client, query({ pack: 'g2' }), { scope: null, viewerId: null });
    expect(one.rows.map((r) => r.activityId)).toEqual(['r2']);
    const none = await computeWorkoutsTable(mem.client, query(), { scope: new Set(), viewerId: null });
    expect(none).toMatchObject({ rows: [], meta: { total: 0, pages: 1 } });
  });
});

describe('load (עומס)', () => {
  const stored = (id: string, load: number | null, over: Record<string, unknown> = {}) => ({
    activity_id: id, athlete_id: A, activity_date: '2026-12-11', load, source: 'hr', threshold_sec: null, basis_test_date: null, formula_version: LOAD_VERSION, ...over,
  });
  const loadsOf = async (opts: { loadIds?: Set<string> | null }) => {
    const out = await computeWorkoutsTable(mem.client, query(), { scope: null, viewerId: 'c1', ...opts });
    return Object.fromEntries(out.rows.map((r) => [r.activityId, r.load]));
  };
  beforeEach(() => {
    mem.tables.athletes.push(athlete(A), athlete(B));
    mem.tables.athlete_activities.push(run('r1', A, '2026-12-11T05:00:00Z', 8000), run('r2', B, '2026-12-11T05:00:00Z', 9000), run('r3', A, '2026-12-12T05:00:00Z', 5000));
    mem.tables.activity_loads.push(stored('r1', 61), stored('r2', 72, { athlete_id: B }));
  });

  it('the stored number, for the runners the caller may read; an unpriced run is null and is not priced', async () => {
    expect(await loadsOf({ loadIds: null })).toEqual({ r1: 61, r2: 72, r3: null });
    expect(await loadsOf({ loadIds: new Set([A]) })).toEqual({ r1: 61, r2: null, r3: null });
    expect(mem.log.every((q) => q.op === 'select')).toBe(true);
  });

  it('NEGATIVE: nobody\'s load when none is allowed, and the table is not even read', async () => {
    expect(await loadsOf({ loadIds: new Set() })).toEqual({ r1: null, r2: null, r3: null });
    expect(await loadsOf({})).toEqual({ r1: null, r2: null, r3: null });
    expect(mem.log.some((q) => q.table === 'activity_loads')).toBe(false);
  });

  it('a hidden heart rate hides the load made of it; a stored pace is ignored', async () => {
    mem.tables.feed_items.push({ activity_id: 'r1', payload: { hiddenFields: ['heart_rate'] } }, { activity_id: 'r2', payload: { hiddenFields: ['pace'] } });
    expect(await loadsOf({ loadIds: null })).toEqual({ r1: null, r2: 72, r3: null });
  });

  it('a row the academy screens would price again is left out: old formula, a newer or corrected test, late laps', async () => {
    const test = { id: 't1', athlete_id: A, test_date: '2026-12-01', protocol: '30min', duration_sec: 1800, distance_m: 7143, excluded_reason: null, status: 'approved' };
    mem.tables.activity_loads.length = 0;
    mem.tables.activity_loads.push(stored('r1', 61, { formula_version: LOAD_VERSION - 1 }), stored('r2', 72, { athlete_id: B }));
    expect(await loadsOf({ loadIds: null })).toMatchObject({ r1: null, r2: 72 });
    mem.tables.activity_loads[0] = stored('r1', 61);
    mem.tables.academy_tests.push(test); // r1 was priced with no test; now one is valid that day
    expect(await loadsOf({ loadIds: null })).toMatchObject({ r1: null, r2: 72 });
    mem.tables.activity_loads[0] = stored('r1', 61, { source: 'pace', basis_test_date: '2026-12-01', threshold_sec: 252 });
    expect(await loadsOf({ loadIds: null })).toMatchObject({ r1: 61 });
    mem.tables.activity_loads[0] = stored('r1', 61, { source: 'pace', basis_test_date: '2026-12-01', threshold_sec: 260 });
    expect(await loadsOf({ loadIds: null })).toMatchObject({ r1: null });
  });

  it('before migration 142 the table answers, with no load', async () => {
    const { activity_loads: _drop, ...noLoads } = SCHEMA;
    const rows = mem.tables;
    mem = createMemoryDb({ schema: noLoads, maxRows: 1000 });
    for (const t of ['athletes', 'groups', 'athlete_activities'] as const) mem.tables[t].push(...rows[t]);
    expect(await loadsOf({ loadIds: null })).toEqual({ r1: null, r2: null, r3: null });
  });
});

describe('sortWorkouts (pure)', () => {
  const row = (id: string, over: Record<string, unknown>) => ({
    activityId: id, date: '2026-12-11', startTime: '2026-12-11T05:00:00Z', athleteId: A, name: 'n', pack: null, squad: null,
    groupId: null, km: 5, timeSec: 1500, paceSec: 300, hr: 140, planPct: null, source: 'garmin', load: null, ...over,
  });
  it('nulls last in both directions, ties newest first then by id', () => {
    const rows = [row('a', { hr: null }), row('b', { hr: 150 }), row('c', { hr: 130 }), row('d', { hr: 150, startTime: '2026-12-12T05:00:00Z' })];
    expect(sortWorkouts(rows, 'hr', 'asc').map((r) => r.activityId)).toEqual(['c', 'd', 'b', 'a']);
    expect(sortWorkouts(rows, 'hr', 'desc').map((r) => r.activityId)).toEqual(['d', 'b', 'c', 'a']);
  });
});

// ── The route ────────────────────────────────────────────────────────────────

describe('GET /api/coach/workouts', () => {
  it('gates, flags, validates and scopes', async () => {
    vi.resetModules();
    const state = { denied: null as Response | null, flag: true, role: 'academy_coach' };
    const scope = new Set([A]);
    const compute = vi.fn(async () => ({ meta: {}, rows: [] }));
    vi.doMock('@/lib/auth/self-or-staff', () => ({
      requireStaffCaller: async () => ({ denied: state.denied, caller: { athleteId: 'coach-1', isStaff: true, isSuperUser: false, role: state.role, roles: [] } }),
    }));
    vi.doMock('@/lib/features/server', () => ({ isFeatureEnabled: async (k: string) => k === 'coach_workouts_table' && state.flag }));
    vi.doMock('@/lib/academy/staff-scope', () => ({ staffAthleteScope: async () => scope }));
    vi.doMock('@/lib/academy/trainee-coaches', async (orig) => ({ ...(await orig<object>()), traineeIdsOfCoach: async () => (state.role === 'academy_coach' ? [A] : []) }));
    vi.doMock('@/lib/coach/workouts-table', async (orig) => ({ ...(await orig<object>()), computeWorkoutsTable: compute }));
    const { GET } = await import('@/app/api/coach/workouts/route');
    const req = (q = '') => new Request(`https://x.test/api/coach/workouts${q}`);

    state.denied = new Response('no', { status: 403 });
    expect((await GET(req())).status).toBe(403);
    state.denied = null;
    state.flag = false;
    expect((await GET(req())).status).toBe(404);
    state.flag = true;
    expect((await GET(req('?sort=email'))).status).toBe(400);
    expect(compute).not.toHaveBeenCalled();

    const ok = await GET(req('?from=2026-12-01&to=2026-12-07&sort=km&pack=g1'));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('private, no-store');
    expect(compute).toHaveBeenCalledWith(expect.anything(),
      expect.objectContaining({ from: '2026-12-01', to: '2026-12-07', sort: 'km', dir: 'desc', groupId: 'g1' }),
      { scope, viewerId: 'coach-1', loadIds: new Set([A, 'coach-1']) });

    // Whose load: a club coach nobody's but their own, a manager everyone's in scope.
    state.role = 'coach';
    await GET(req());
    expect(compute).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), { scope, viewerId: 'coach-1', loadIds: new Set(['coach-1']) });
    state.role = 'admin';
    await GET(req());
    expect(compute).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), { scope, viewerId: 'coach-1', loadIds: null });
  });
});
