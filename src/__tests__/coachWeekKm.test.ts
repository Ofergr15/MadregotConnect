import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/**
 * TP §2 rank 8 — lib/coach/week-km (against the in-memory PostgREST stand-in) and
 * GET /api/coach/week-km. The current week must equal the roster's numbers for the same
 * runner (weekTarget / toDateTarget / planKm), so the two screens cannot disagree.
 *
 * Fixed clock: Wednesday 2026-12-16, noon in Israel. Plan weeks 11-22 .. 12-13.
 */

const SCHEMA = {
  athletes: ['id', 'coach_id', 'name', 'avatar_url', 'group_id', 'is_academy', 'created_at', 'status', 'approved', 'role', 'availability', 'availability_set_by', 'availability_since', 'approved_at'],
  groups: ['id', 'name'],
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'created_at', 'status'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'moving_duration', 'average_pace', 'average_hr',
    'activity_type', 'source', 'laps', 'executed_workout', 'elevation_gain'],
  workout_feedback: ['athlete_id', 'pain', 'pain_detail', 'difficulty', 'created_at'],
  activity_plan_matches: ['athlete_id', 'weekly_plan_id', 'workout_key', 'activity_id'],
  athlete_lists: ['id', 'name', 'note', 'created_at'],
  athlete_list_members: ['list_id', 'athlete_id'],
};

let mem = createMemoryDb({ schema: SCHEMA, maxRows: 1000 });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));

const { computeWeekKm } = await import('@/lib/coach/week-km');
const { computeRoster } = await import('@/lib/coach/roster-server');

const NOW = new Date('2026-12-16T10:00:00Z');
const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'aaaaaaaa-0000-4000-8000-000000000002';

const easy = (dayOfWeek: number, name: string, km = 10) => ({
  dayOfWeek, name, distanceMinKm: km, distanceMaxKm: km,
  steps: [{ type: 'active', durationType: 'distance', durationValue: km * 1000 }],
});
const WEEK = { workouts: [easy(0, 'Sun'), easy(1, 'Mon', 8), easy(3, 'Wed', 12), easy(5, 'Fri', 6)] };
const athlete = (id: string, over: Record<string, unknown> = {}) => ({
  id, coach_id: COACH_ID, name: `Runner ${id.slice(-1)}`, avatar_url: null, group_id: 'g1', is_academy: false,
  created_at: '2026-01-01T00:00:00Z', status: 'active', approved: true, role: 'athlete', availability: 'active', availability_set_by: null,
  ...over,
});
const run = (id: string, athleteId: string, day: string, meters: number) => ({
  id, athlete_id: athleteId, start_time: `${day}T06:00:00Z`, distance: meters, duration: meters * 0.3, moving_duration: null,
  average_pace: 300, average_hr: null, activity_type: 'running', source: 'garmin', laps: null, executed_workout: null, elevation_gain: 0,
});

beforeEach(() => {
  mem = createMemoryDb({ schema: SCHEMA, maxRows: 1000 });
  mem.tables.groups.push({ id: 'g1', name: 'Group 1' }, { id: 'g2', name: 'Group 2' });
  for (const [i, w] of ['2026-11-22', '2026-11-29', '2026-12-06', '2026-12-13'].entries()) {
    mem.tables.weekly_plans.push({ id: `p${i}`, coach_id: COACH_ID, athlete_id: null, week_start_date: w, parsed_workouts: WEEK, created_at: '2026-11-01T00:00:00Z', status: 'pushed' });
  }
});

describe('computeWeekKm', () => {
  it('planned vs done per plan week, oldest first', async () => {
    mem.tables.athletes.push(athlete(A));
    mem.tables.athlete_activities.push(
      run('r1', A, '2026-12-06', 10000), run('r2', A, '2026-12-12', 14000), // week 12-06: Sat counts
      run('r3', A, '2026-12-13', 10000), run('r4', A, '2026-12-15', 5000), // this week so far
    );
    const out = await computeWeekKm(mem.client, { scope: null, now: NOW });
    expect(out.meta).toEqual({ today: '2026-12-16', anchor: 'plan-week', weeks: ['2026-11-22', '2026-11-29', '2026-12-06', '2026-12-13'] });
    const w = out.runners[0].weeks;
    expect(w[0]).toEqual({ week: '2026-11-22', planned: 36, plannedMin: 36, plannedMax: 36, plannedToDate: 36, plannedToDateMin: 36, plannedToDateMax: 36, done: 0, pct: 0 });
    expect(w[2]).toEqual({ week: '2026-12-06', planned: 36, plannedMin: 36, plannedMax: 36, plannedToDate: 36, plannedToDateMin: 36, plannedToDateMax: 36, done: 24, pct: 67 });
    expect(w[3]).toEqual({ week: '2026-12-13', planned: 36, plannedMin: 36, plannedMax: 36, plannedToDate: 30, plannedToDateMin: 30, plannedToDateMax: 30, done: 15, pct: 42 });
  });

  it('this week equals the roster\'s weekTarget / toDateTarget / planKm', async () => {
    mem.tables.athletes.push(athlete(A), athlete(B, { group_id: 'g2', created_at: '2026-12-14T00:00:00Z' }));
    mem.tables.athlete_activities.push(run('r1', A, '2026-12-13', 9000), run('r2', A, '2026-12-14', 3000), run('r3', B, '2026-12-16', 7000));
    const [km, roster] = await Promise.all([computeWeekKm(mem.client, { scope: null, now: NOW }), computeRoster(mem.client, { now: NOW })]);
    for (const r of roster.runners) {
      const mine = km.runners.find((x) => x.id === r.id)!.weeks.at(-1)!;
      expect([mine.planned, mine.plannedToDate, mine.done], r.id).toEqual([r.weekTarget, r.toDateTarget, r.planKm]);
    }
  });

  it('a session written as a range: low and high beside the same sums, on both screens (item 134)', async () => {
    mem.tables.athletes.push(athlete(A));
    mem.tables.weekly_plans.find((p) => p.week_start_date === '2026-12-13')!.parsed_workouts = {
      workouts: [{ ...easy(0, 'Sun', 8), distanceMaxKm: 13 }, easy(1, 'Mon', 8), { ...easy(5, 'Fri', 6), distanceMaxKm: 10 }],
    };
    const [km, roster] = await Promise.all([computeWeekKm(mem.client, { scope: null, now: NOW }), computeRoster(mem.client, { now: NOW })]);
    expect(km.runners[0].weeks.at(-1)).toMatchObject({ planned: 26.5, plannedMin: 22, plannedMax: 31, plannedToDate: 18.5, plannedToDateMin: 16, plannedToDateMax: 21 });
    expect(roster.runners[0]).toMatchObject({ weekTarget: 26.5, weekTargetMin: 22, weekTargetMax: 31, toDateTarget: 18.5, toDateTargetMin: 16, toDateTargetMax: 21 });
    expect(roster.runners[0].strip[0]).toMatchObject({ plannedKm: 10.5, plannedKmMin: 8, plannedKmMax: 13 });
    expect(roster.runners[0].strip[1]).not.toHaveProperty('plannedKmMin');
  });

  it('reads only the runners in scope; weeks and pack', async () => {
    mem.tables.athletes.push(athlete(A), athlete(B, { group_id: 'g2' }));
    const scoped = await computeWeekKm(mem.client, { scope: new Set([A]), weeks: 2, now: NOW });
    expect(scoped.runners.map((r) => r.id)).toEqual([A]);
    expect(scoped.meta.weeks).toEqual(['2026-12-06', '2026-12-13']);
    expect(JSON.stringify(mem.log).includes(B)).toBe(false);
    const pack = await computeWeekKm(mem.client, { scope: null, groupId: 'g2', now: NOW });
    expect(pack.runners.map((r) => r.id)).toEqual([B]);
  });

  it('past the 1000-row cap', async () => {
    mem.tables.athletes.push(athlete(A));
    // 1,100 strides of 100 m a minute apart (30 s each: no two overlap, so none are twins).
    for (let i = 0; i < 1100; i++) {
      const t = new Date(Date.UTC(2026, 11, 14, 0, i)).toISOString();
      mem.tables.athlete_activities.push({ ...run(`x${String(i).padStart(4, '0')}`, A, '2026-12-14', 100), start_time: t });
    }
    const out = await computeWeekKm(mem.client, { scope: null, weeks: 1, now: NOW });
    expect(out.runners[0].weeks[0].done).toBe(110);
  });
});

describe('GET /api/coach/week-km', () => {
  it('gates, flags, validates and scopes', async () => {
    vi.resetModules();
    const state = { denied: null as Response | null, flag: true };
    const scope = new Set([A]);
    const compute = vi.fn(async () => ({ meta: {}, runners: [] }));
    vi.doMock('@/lib/auth/self-or-staff', () => ({
      requireStaffCaller: async () => ({ denied: state.denied, caller: { athleteId: 'c1', isStaff: true, isSuperUser: false, role: 'coach', roles: ['coach'] } }),
    }));
    vi.doMock('@/lib/features/server', () => ({ isFeatureEnabled: async (k: string) => k === 'coach_week_km' && state.flag }));
    vi.doMock('@/lib/academy/staff-scope', () => ({ staffAthleteScope: async () => scope }));
    vi.doMock('@/lib/coach/week-km', async (orig) => ({ ...(await orig<object>()), computeWeekKm: compute }));
    const { GET } = await import('@/app/api/coach/week-km/route');
    const req = (q = '') => new Request(`https://x.test/api/coach/week-km${q}`);

    state.denied = new Response('no', { status: 403 });
    expect((await GET(req())).status).toBe(403);
    state.denied = null;
    state.flag = false;
    expect((await GET(req())).status).toBe(404);
    state.flag = true;
    expect((await GET(req('?weeks=13'))).status).toBe(400);
    expect((await GET(req('?weeks=0'))).status).toBe(400);
    expect((await GET(req('?pack=a;b'))).status).toBe(400);
    expect(compute).not.toHaveBeenCalled();
    const ok = await GET(req('?weeks=6&pack=g1'));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('private, no-store');
    expect(compute).toHaveBeenCalledWith(expect.anything(), { scope, weeks: 6, groupId: 'g1' });
  });
});
