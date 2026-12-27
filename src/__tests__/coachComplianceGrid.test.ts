import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/**
 * TP §2 rank 1 — lib/coach/team-grid (computeTeamGrid against the in-memory PostgREST
 * stand-in) and GET /api/coach/compliance-grid (gate, flag, scope).
 *
 * Fixed clock: Wednesday 2026-12-16, noon in Israel. The grid spans 12-09 .. 12-23,
 * plan weeks 12-06, 12-13, 12-20.
 */

const SCHEMA = {
  athletes: ['id', 'coach_id', 'name', 'avatar_url', 'group_id', 'is_academy', 'created_at', 'status', 'approved', 'role', 'availability', 'availability_set_by', 'availability_since', 'approved_at'],
  groups: ['id', 'name'],
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'created_at', 'status'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'moving_duration', 'average_pace', 'average_hr', 'activity_type', 'source'],
  activity_plan_matches: ['athlete_id', 'weekly_plan_id', 'workout_key', 'activity_id'],
};

let mem = createMemoryDb({ schema: SCHEMA });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));

const { computeTeamGrid, gridDays, gridCells, pastCounts } = await import('@/lib/coach/team-grid');

const NOW = new Date('2026-12-16T10:00:00Z');
const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'aaaaaaaa-0000-4000-8000-000000000002';
const C = 'aaaaaaaa-0000-4000-8000-000000000003';

const easy = (dayOfWeek: number, name: string, km = 10) => ({
  dayOfWeek, name, distanceMinKm: km, distanceMaxKm: km,
  steps: [{ type: 'active', durationType: 'distance', durationValue: km * 1000 }],
});
const WEEK = { workouts: [easy(0, 'Sun easy'), easy(1, 'Mon easy'), easy(3, 'Wed easy'), easy(5, 'Fri easy')] };

const athlete = (id: string, over: Record<string, unknown> = {}) => ({
  id, coach_id: COACH_ID, name: `Runner ${id.slice(-1)}`, avatar_url: null, group_id: 'g1', is_academy: false,
  created_at: '2026-01-01T00:00:00Z', status: 'active', approved: true, role: 'athlete', availability: 'active', availability_set_by: null,
  ...over,
});
const run = (id: string, athleteId: string, day: string, meters: number) => ({
  id, athlete_id: athleteId, start_time: `${day}T06:00:00Z`, distance: meters, duration: meters * 0.3, moving_duration: null,
  average_pace: 300, average_hr: null, activity_type: 'running', source: 'garmin',
});

beforeEach(() => {
  mem = createMemoryDb({ schema: SCHEMA });
  mem.tables.groups.push({ id: 'g1', name: 'Group 1' }, { id: 'g2', name: 'Group 2' });
  for (const [i, w] of ['2026-12-06', '2026-12-13', '2026-12-20'].entries()) {
    mem.tables.weekly_plans.push({ id: `p${i}`, coach_id: COACH_ID, athlete_id: null, week_start_date: w, parsed_workouts: WEEK, created_at: '2026-12-01T00:00:00Z', status: 'pushed' });
  }
});

describe('gridDays', () => {
  it('is the 7 days before and after, inclusive', () => {
    const d = gridDays('2026-12-16');
    expect(d).toHaveLength(15);
    expect(d[0]).toBe('2026-12-09');
    expect(d[7]).toBe('2026-12-16');
    expect(d[14]).toBe('2026-12-23');
  });
});

describe('computeTeamGrid', () => {
  it('colours each day of one runner', async () => {
    mem.tables.athletes.push(athlete(A));
    mem.tables.athlete_activities.push(
      run('r1', A, '2026-12-13', 10000), // Sunday, as planned → green
      run('r2', A, '2026-12-15', 5000), // Tuesday, no session → unplanned
      run('r3', A, '2026-12-11', 4000), // Friday 12-11, 4 of 10 km → orange ▼
    );
    const g = await computeTeamGrid(mem.client, { scope: null, now: NOW });
    expect(g.meta).toMatchObject({ today: '2026-12-16', from: '2026-12-09', to: '2026-12-23' });
    const cells = new Map(g.packs[0].runners[0].cells.map((c) => [c.date, c]));
    expect(cells.get('2026-12-13')).toMatchObject({ kind: 'planned', color: 'green', pct: 100, plannedKm: 10, doneKm: 10, name: 'Sun easy' });
    expect(cells.get('2026-12-14')).toMatchObject({ kind: 'planned', color: 'red', doneKm: null });
    expect(cells.get('2026-12-15')).toMatchObject({ kind: 'unplanned', color: null, doneKm: 5 });
    expect(cells.get('2026-12-16')).toMatchObject({ kind: 'planned', color: 'grey' }); // today, not yet run
    expect(cells.get('2026-12-17')).toMatchObject({ kind: 'rest', color: null, doneKm: null });
    expect(cells.get('2026-12-18')).toMatchObject({ kind: 'planned', color: 'grey' }); // ahead
    expect(cells.get('2026-12-11')).toMatchObject({ kind: 'planned', color: 'orange', caret: 'down', pct: 40, measure: 'distance' });
    // 12-09 Wed (red), 12-11 Fri (orange), 12-13 (green), 12-14 (red), 12-16 today (grey)
    expect(g.packs[0].runners[0].past).toEqual({ green: 1, yellow: 0, orange: 1, red: 2, grey: 1 });
  });

  it.each([
    ['one number', easy(0, 'Sun easy')],
    ['a range the coach wrote', { ...easy(0, 'Sun easy'), distanceMinKm: 8, distanceMaxKm: 13 }],
  ])('a session in km run with no distance (a treadmill) is done, without a percent: %s', async (_n, session) => {
    mem.tables.athletes.push(athlete(A));
    mem.tables.weekly_plans.find((p) => p.id === 'p1')!.parsed_workouts = { workouts: [session] };
    mem.tables.athlete_activities.push({ ...run('r1', A, '2026-12-13', 0), duration: 3000, average_pace: null });
    const g = await computeTeamGrid(mem.client, { scope: null, now: NOW });
    const [runner] = g.packs[0].runners;
    const cell = runner.cells.find((c) => c.date === '2026-12-13')!;
    expect(cell).toMatchObject({ kind: 'planned', color: 'green', caret: null, pct: null, measure: null, doneKm: null });
    expect(cell).not.toHaveProperty('rangePct');
    expect(cell.plannedKm).toBeGreaterThan(0);
    expect(runner.past.green).toBe(1);
  });

  it('a very short run that has a distance is still measured', async () => {
    mem.tables.athletes.push(athlete(A));
    mem.tables.athlete_activities.push(run('r1', A, '2026-12-13', 400));
    const g = await computeTeamGrid(mem.client, { scope: null, now: NOW });
    expect(g.packs[0].runners[0].cells.find((c) => c.date === '2026-12-13')).toMatchObject({ color: 'orange', caret: 'down', pct: 4, measure: 'distance' });
  });

  it('runKm, only when asked: a ride-only day, a ride and a run, and a session day', async () => {
    mem.tables.athletes.push(athlete(A));
    const ride = (id: string, day: string, meters: number) => ({ ...run(id, A, day, meters), start_time: `${day}T15:00:00Z`, activity_type: 'cycling' });
    mem.tables.athlete_activities.push(
      ride('b1', '2026-12-10', 40000),                                       // Thursday, no session: a ride only
      ride('b2', '2026-12-15', 40000), run('r2', A, '2026-12-15', 18000),    // Tuesday, no session: a ride and a run
      ride('b3', '2026-12-13', 40000), run('r3', A, '2026-12-13', 10000),    // Sunday, a session run, and a ride
      ride('b4', '2026-12-14', 40000),                                       // Monday, a session: only a ride
    );
    const rowOf = async (runKm?: boolean) => (await computeTeamGrid(mem.client, { scope: null, now: NOW, runKm })).packs[0].runners[0];
    const asked = new Map((await rowOf(true)).cells.map((c) => [c.date, c]));
    expect(asked.get('2026-12-10')).toMatchObject({ kind: 'unplanned', color: null, doneKm: 40, runKm: null });
    expect(asked.get('2026-12-15')).toMatchObject({ kind: 'unplanned', color: null, doneKm: 58, runKm: 18 });
    expect(asked.get('2026-12-13')).toMatchObject({ kind: 'planned', color: 'green', doneKm: 10, runKm: 10 });
    expect(asked.get('2026-12-14')).toMatchObject({ kind: 'planned', color: 'red', doneKm: null, runKm: null });
    expect(asked.get('2026-12-17')).toMatchObject({ kind: 'rest', doneKm: null, runKm: null });

    const plain = JSON.stringify(await rowOf());
    expect(plain).not.toContain('runKm');
    expect(plain).toBe(JSON.stringify(await rowOf(true), (k, v) => (k === 'runKm' ? undefined : v)));
  });

  it('days before the runner joined are not theirs to miss', async () => {
    mem.tables.athletes.push(athlete(A, { created_at: '2026-12-14T08:00:00Z' }));
    const g = await computeTeamGrid(mem.client, { scope: null, now: NOW });
    const cells = new Map(g.packs[0].runners[0].cells.map((c) => [c.date, c]));
    expect(cells.get('2026-12-13')?.kind).toBe('rest');
    expect(cells.get('2026-12-14')).toMatchObject({ kind: 'planned', color: 'red' });
  });

  it('joined by the approval, not by the sign-up before it; an earlier session they did stays', async () => {
    mem.tables.athletes.push(athlete(A, { created_at: '2026-12-08T08:00:00Z', approved_at: '2026-12-16T06:00:00Z' }));
    mem.tables.athlete_activities.push(run('r0', A, '2026-12-11', 10000), run('r1', A, '2026-12-13', 10000));
    const g = await computeTeamGrid(mem.client, { scope: null, now: NOW });
    const cells = new Map(g.packs[0].runners[0].cells.map((c) => [c.date, c]));
    expect(cells.get('2026-12-13')).toMatchObject({ kind: 'planned', color: 'green' });
    expect(cells.get('2026-12-14')?.kind).toBe('rest');
    // The week before was not theirs at all: a run in it is only a run.
    expect(cells.get('2026-12-09')?.kind).toBe('rest');
    expect(cells.get('2026-12-11')?.kind).toBe('unplanned');
  });

  it('reads only the runners in the caller scope, and only their runs', async () => {
    mem.tables.athletes.push(athlete(A), athlete(B), athlete(C, { group_id: 'g2' }));
    mem.tables.athlete_activities.push(run('r1', A, '2026-12-13', 10000), run('r2', B, '2026-12-13', 10000));
    const g = await computeTeamGrid(mem.client, { scope: new Set([A]), now: NOW });
    const ids = g.packs.flatMap((p) => p.runners.map((r) => r.id));
    expect(ids).toEqual([A]);
    // No query reached a runner outside the scope.
    const seen = JSON.stringify(mem.log);
    expect(seen.includes(B)).toBe(false);
  });

  it('an empty scope is an empty grid', async () => {
    mem.tables.athletes.push(athlete(A));
    const g = await computeTeamGrid(mem.client, { scope: new Set(), now: NOW });
    expect(g.packs).toEqual([]);
  });

  it('groups by pack in squad order and filters to one pack', async () => {
    mem.tables.athletes.push(athlete(C, { group_id: 'g2', name: 'Zed' }), athlete(B, { name: 'Bee' }), athlete(A, { name: 'Ay' }));
    const all = await computeTeamGrid(mem.client, { scope: null, now: NOW });
    expect(all.packs.map((p) => [p.squad, p.groupId, p.runners.map((r) => r.name)])).toEqual([
      [1, 'g1', ['Ay', 'Bee']],
      [2, 'g2', ['Zed']],
    ]);
    const one = await computeTeamGrid(mem.client, { scope: null, groupId: 'g2', now: NOW });
    expect(one.packs.map((p) => p.groupId)).toEqual(['g2']);
  });

  it('an explicit week in the past is judged whole', async () => {
    mem.tables.athletes.push(athlete(A));
    const g = await computeTeamGrid(mem.client, { scope: null, center: '2026-12-02', now: NOW });
    expect(g.meta.days[0]).toBe('2026-11-25');
    const cells = new Map(g.packs[0].runners[0].cells.map((c) => [c.date, c]));
    expect(cells.get('2026-12-06')).toMatchObject({ kind: 'planned', color: 'red' });
  });
});

describe('gridCells / pastCounts (pure)', () => {
  it('an optional session not run is grey, never red', () => {
    const w = {
      date: '2026-12-14', name: 'opt', completed: false, planned: { optional: true } as never, actual: null,
      distance: { plannedMin: 5000, plannedMax: 5000, actual: null }, duration: { planned: 1500, actual: null, estimated: true },
    } as never;
    const [c] = gridCells(['2026-12-14'], '2026-12-16', [w], []);
    expect(c).toMatchObject({ kind: 'planned', color: 'grey', optional: true });
    expect(pastCounts([c], '2026-12-16')).toMatchObject({ grey: 1, red: 0 });
  });

  it('runKm, when asked, is on the day\'s second workout too', () => {
    const second = {
      date: '2026-12-14', name: 'evening', completed: true, planned: { optional: true } as never,
      actual: { id: 'x', date: '2026-12-14', distance: 5000, duration: 1500, activityType: 'running' },
      distance: { plannedMin: 5000, plannedMax: 5000, actual: 5000 }, duration: { planned: 1500, actual: 1500, estimated: true },
    } as never;
    const of = (withRunKm?: boolean) => gridCells(['2026-12-14'], '2026-12-16', [second], [], [second], withRunKm)[0];
    expect(of(true)).toMatchObject({ runKm: 5, sameDay: [{ doneKm: 5, runKm: 5 }] });
    expect(JSON.stringify(of())).not.toContain('runKm');
  });
});

// ── The route ────────────────────────────────────────────────────────────────

describe('GET /api/coach/compliance-grid', () => {
  it('gates, flags and scopes', async () => {
    vi.resetModules();
    const state = { denied: null as Response | null, flag: true, scope: new Set([A]) as Set<string> | null };
    const compute = vi.fn(async () => ({ meta: {}, packs: [] }));
    vi.doMock('@/lib/auth/self-or-staff', () => ({
      requireStaffCaller: async () => ({ denied: state.denied, caller: { athleteId: 'coach-1', isStaff: true, isSuperUser: false, role: 'academy_coach', roles: [] } }),
    }));
    vi.doMock('@/lib/features/server', () => ({ isFeatureEnabled: async (k: string) => k === 'coach_compliance_grid' && state.flag }));
    vi.doMock('@/lib/academy/staff-scope', () => ({ staffAthleteScope: async () => state.scope }));
    vi.doMock('@/lib/coach/team-grid', () => ({ computeTeamGrid: compute }));
    const { GET } = await import('@/app/api/coach/compliance-grid/route');
    const req = (q = '') => new Request(`https://x.test/api/coach/compliance-grid${q}`);

    state.denied = new Response('no', { status: 403 });
    expect((await GET(req())).status).toBe(403);
    state.denied = null;

    state.flag = false;
    expect((await GET(req())).status).toBe(404);
    state.flag = true;

    expect((await GET(req('?date=16-12-2026'))).status).toBe(400);
    expect((await GET(req('?pack=a;b'))).status).toBe(400);
    expect(compute).not.toHaveBeenCalled();

    const ok = await GET(req('?date=2026-12-16&pack=g1'));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('private, no-store');
    expect(compute).toHaveBeenCalledWith(expect.anything(), { scope: state.scope, center: '2026-12-16', groupId: 'g1' });
  });
});
