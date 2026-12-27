import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/**
 * TP §2 rank 3 (F-09) — lib/coach/runner-month (computeRunnerMonth against the in-memory
 * PostgREST stand-in) and GET /api/coach/athlete/[id]/month (gate, flag, scope).
 *
 * Fixed clock: Wednesday 2026-12-16, noon in Israel. December 2026 touches the plan weeks
 * 11-29, 12-06, 12-13, 12-20, 12-27.
 */

const SCHEMA = {
  athletes: ['id', 'coach_id', 'name', 'avatar_url', 'group_id', 'is_academy', 'created_at', 'status', 'approved', 'role', 'availability', 'availability_set_by', 'availability_since', 'approved_at'],
  groups: ['id', 'name', 'coach_id', 'pace_profile'],
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'created_at', 'status'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'moving_duration', 'average_pace', 'average_hr', 'activity_type', 'source'],
  activity_plan_matches: ['athlete_id', 'weekly_plan_id', 'workout_key', 'activity_id'],
};

/** The first week a youth and a trainee with no pack have no club week (lib/plans/club-week-from.ts): long ago, but where a test unsets it. */
let ruleFrom: string | null = '2000-01-02';
vi.mock('@/lib/plans/club-week-from', () => ({ get CLUB_WEEK_RULE_FROM() { return ruleFrom; } }));

/** The table whose reads fail; 'own' = only the read of runners' own weeks. */
let broken: string | null = null;
const open = (schema: Record<string, string[]> = SCHEMA) => createMemoryDb({
  schema,
  fail: (q) => (q.table === broken || (broken === 'own' && q.table === 'weekly_plans' && q.filters.some((f) => f.startsWith('athlete_id=in'))) ? { code: '57014', message: 'down' } : null),
});
let mem = open();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));

const { computeRunnerMonth, monthPlanWeeks, monthWeeks } = await import('@/lib/coach/runner-month');
const { clearYouthCache } = await import('@/lib/youth/world');

const NOW = new Date('2026-12-16T10:00:00Z');
const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'aaaaaaaa-0000-4000-8000-000000000002';
const WEEKS = ['2026-11-29', '2026-12-06', '2026-12-13', '2026-12-20', '2026-12-27'];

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

const fill = () => {
  mem.tables.groups.push({ id: 'g1', name: 'Group 1', coach_id: COACH_ID, pace_profile: null });
  for (const [i, w] of WEEKS.entries()) {
    mem.tables.weekly_plans.push({ id: `p${i}`, coach_id: COACH_ID, athlete_id: null, week_start_date: w, parsed_workouts: WEEK, created_at: '2026-11-01T00:00:00Z', status: 'pushed' });
  }
};
beforeEach(() => { ruleFrom = '2000-01-02'; broken = null; mem = open(); fill(); clearYouthCache(); });

describe('monthPlanWeeks (pure)', () => {
  it('is every Sunday week the month touches', () => {
    expect(monthPlanWeeks('2026-12')).toEqual(WEEKS);
    // February 2026 starts on a Sunday and ends on a Saturday: exactly four rows.
    expect(monthPlanWeeks('2026-02')).toEqual(['2026-02-01', '2026-02-08', '2026-02-15', '2026-02-22']);
  });
});

describe('computeRunnerMonth', () => {
  it('lays out whole weeks with planned vs done and week totals', async () => {
    mem.tables.athletes.push(athlete(A));
    mem.tables.athlete_activities.push(
      run('r1', A, '2026-12-13', 10000), // Sunday, as planned → green
      run('r2', A, '2026-12-15', 5000), // Tuesday, no session → unplanned
      run('r3', A, '2026-12-11', 4000), // Friday 12-11, 4 of 10 km → orange
    );
    const m = await computeRunnerMonth(mem.client, { athleteId: A, month: '2026-12', scope: null, now: NOW });
    expect(m).not.toBeNull();
    expect(m!.month).toBe('2026-12');
    expect(m!.today).toBe('2026-12-16');
    expect(m!.weeks.map((w) => w.week)).toEqual(WEEKS);
    expect(m!.weeks.every((w) => w.days.length === 7)).toBe(true);

    const first = m!.weeks[0].days;
    expect(first[0]).toMatchObject({ date: '2026-11-29', inMonth: false });
    expect(first[2]).toMatchObject({ date: '2026-12-01', inMonth: true });

    const w3 = m!.weeks[2];
    expect(w3.days[0]).toMatchObject({ date: '2026-12-13', kind: 'planned', color: 'green', plannedKm: 10, doneKm: 10 });
    expect(w3.days[2]).toMatchObject({ date: '2026-12-15', kind: 'unplanned', doneKm: 5 });
    expect(w3.days[3]).toMatchObject({ date: '2026-12-16', today: true, color: 'grey' });
    expect(w3).toMatchObject({ plannedKm: 40, doneKm: 15, sessions: 4, done: 1 });

    const w2 = m!.weeks[1];
    expect(w2.days[5]).toMatchObject({ date: '2026-12-11', color: 'orange' });
    expect(w2).toMatchObject({ plannedKm: 40, doneKm: 4, sessions: 4, done: 1 });

    // December's sessions up to today: 12-02, 12-04 · 12-06, 12-07, 12-09, 12-11 · 12-13, 12-14, 12-16.
    expect(m!.summary).toEqual({ green: 1, yellow: 0, orange: 1, red: 6, grey: 1 });
    // 17 December sessions of 10 km; 19 km run in December.
    expect(m!.plannedKm).toBe(170);
    expect(m!.doneKm).toBe(19);
  });

  const month = (over: object = {}) => computeRunnerMonth(mem.client, { athleteId: A, month: '2026-12', scope: null, now: NOW, ...over });
  const dayOf = (m: Awaited<ReturnType<typeof month>>, date: string) => m!.weeks.flatMap((w) => w.days).find((d) => d.date === date)!;

  it('a day carries the runs to open: two of one day are both there, in the order they were run', async () => {
    mem.tables.athletes.push(athlete(A));
    mem.tables.athlete_activities.push(
      { ...run('late', A, '2026-12-13', 6000), start_time: '2026-12-13T17:00:00Z' },
      run('early', A, '2026-12-13', 10000),
      run('extra', A, '2026-12-15', 5000), // no session that day
      { ...run('indoor', A, '2026-12-12', 0), activity_type: 'treadmill_running' },
    );
    const m = await month();
    expect(dayOf(m, '2026-12-13').runs).toEqual([{ id: 'early', km: 10 }, { id: 'late', km: 6 }]);
    expect(dayOf(m, '2026-12-15').runs).toEqual([{ id: 'extra', km: 5 }]);
    expect(dayOf(m, '2026-12-12')).toMatchObject({ kind: 'rest', runs: [{ id: 'indoor', km: null }] });
    expect(dayOf(m, '2026-12-14').runs).toEqual([]);
  });

  it('two recordings of one run are one, and a ride is no run', async () => {
    mem.tables.athletes.push(athlete(A));
    mem.tables.athlete_activities.push(
      run('garmin', A, '2026-12-15', 10000),
      { ...run('strava', A, '2026-12-15', 10050), source: 'strava' },
      { ...run('ride', A, '2026-12-12', 40000), activity_type: 'cycling' },
    );
    const m = await month();
    expect(dayOf(m, '2026-12-15').runs.map((r) => r.id)).toEqual(['garmin']);
    expect(dayOf(m, '2026-12-12')).toMatchObject({ kind: 'rest', doneKm: null, runs: [] });
    expect(m!.doneKm).toBe(10);
  });

  it('a session matched to a run of the next day opens that run', async () => {
    mem.tables.athletes.push(athlete(A));
    mem.tables.athlete_activities.push(run('moved', A, '2026-12-15', 10000)); // Tuesday
    mem.tables.activity_plan_matches.push({ athlete_id: A, weekly_plan_id: 'p2', workout_key: 'day-1-part-1-single', activity_id: 'moved' }); // Monday's
    const m = await month();
    expect(dayOf(m, '2026-12-14')).toMatchObject({ color: 'green', runs: [{ id: 'moved', km: 10 }] });
    expect(dayOf(m, '2026-12-15').runs).toEqual([{ id: 'moved', km: 10 }]);
  });

  it.each(['weekly_plans', 'own', 'groups', 'athlete_activities', 'activity_plan_matches', 'athletes'])('%s, not read: an error, never an empty month', async (t) => {
    mem.tables.athletes.push(athlete(A));
    mem.tables.athlete_activities.push(run('r1', A, '2026-12-13', 10000));
    broken = t;
    await expect(month()).rejects.toMatchObject({ message: 'down' });
  });

  it('a youth, or a trainee with no pack, is not measured against the club\'s week, only their own', async () => {
    mem = open({ ...SCHEMA, athletes: [...SCHEMA.athletes, 'is_youth'] });
    fill();
    mem.tables.athletes.push(athlete(A, { is_youth: true }), athlete(B, { is_academy: true, group_id: null }));
    mem.tables.athlete_activities.push(run('r1', A, '2026-12-13', 10000));
    const m = await month();
    expect(m!.weeks.every((w) => w.sessions === 0)).toBe(true);
    expect(dayOf(m, '2026-12-13')).toMatchObject({ kind: 'unplanned', doneKm: 10, runs: [{ id: 'r1', km: 10 }] });
    expect((await month({ athleteId: B }))!.plannedKm).toBe(0);
    mem.tables.weekly_plans.push({ id: 'own', coach_id: COACH_ID, athlete_id: A, week_start_date: '2026-12-13', parsed_workouts: { workouts: [easy(0, 'Own')] }, created_at: '2026-12-10T00:00:00Z', status: 'pushed' });
    expect(dayOf(await month(), '2026-12-13')).toMatchObject({ kind: 'planned', name: 'Own', color: 'green' });
  });

  it('with no first week set they are still measured against the club\'s week, as before the rule; a week of their own wins', async () => {
    ruleFrom = null;
    mem = open({ ...SCHEMA, athletes: [...SCHEMA.athletes, 'is_youth'] });
    fill();
    mem.tables.athletes.push(athlete(A, { is_youth: true }), athlete(B, { is_academy: true, group_id: null }));
    mem.tables.athlete_activities.push(run('r1', A, '2026-12-13', 10000), run('r2', B, '2026-12-13', 10000));
    for (const athleteId of [A, B]) {
      const m = await month({ athleteId });
      expect(m!.weeks.map((w) => w.sessions)).toEqual([4, 4, 4, 4, 4]);
      expect(m!.plannedKm).toBe(170);
      expect(dayOf(m, '2026-12-13')).toMatchObject({ kind: 'planned', name: 'Sun easy', color: 'green' });
    }
    mem.tables.weekly_plans.push({ id: 'own', coach_id: COACH_ID, athlete_id: B, week_start_date: '2026-12-13', parsed_workouts: { workouts: [easy(0, 'Own')] }, created_at: '2026-12-10T00:00:00Z', status: 'pushed' });
    const m = await month({ athleteId: B });
    expect(dayOf(m, '2026-12-13')).toMatchObject({ name: 'Own', color: 'green' });
    expect(m!.weeks.map((w) => w.sessions)).toEqual([4, 4, 1, 4, 4]);
  });

  it('defaults to this month', async () => {
    mem.tables.athletes.push(athlete(A));
    const m = await computeRunnerMonth(mem.client, { athleteId: A, scope: null, now: NOW });
    expect(m?.month).toBe('2026-12');
  });

  it('reads only the runner asked for — never another runner', async () => {
    mem.tables.athletes.push(athlete(A), athlete(B));
    mem.tables.athlete_activities.push(run('r1', A, '2026-12-13', 10000), run('r2', B, '2026-12-13', 10000));
    const m = await computeRunnerMonth(mem.client, { athleteId: A, month: '2026-12', scope: null, now: NOW });
    expect(m?.runner.id).toBe(A);
    expect(m?.doneKm).toBe(10);
    expect(JSON.stringify(mem.log).includes(B)).toBe(false);
  });

  it('a runner outside the staff scope is never queried', async () => {
    mem.tables.athletes.push(athlete(A), athlete(B));
    const m = await computeRunnerMonth(mem.client, { athleteId: B, month: '2026-12', scope: new Set([A]), now: NOW });
    expect(m).toBeNull();
    expect(mem.log).toEqual([]);
  });

  it('an unknown id (or a non-member) is null', async () => {
    mem.tables.athletes.push(athlete(A));
    expect(await computeRunnerMonth(mem.client, { athleteId: B, month: '2026-12', scope: null, now: NOW })).toBeNull();
  });
});

describe('monthWeeks (pure)', () => {
  it('an optional session counts in neither planned km nor sessions', () => {
    const days = Array.from({ length: 7 }, (_, i) => ({
      date: `2026-12-${String(13 + i).padStart(2, '0')}`, kind: 'rest' as const, color: null, caret: null, pct: null,
      measure: null, name: null, optional: false, plannedKm: null, doneKm: null,
    }));
    days[1] = { ...days[1], kind: 'planned' as never, color: 'grey' as never, optional: true, plannedKm: 8 as never };
    const [w] = monthWeeks('2026-12', '2026-12-16', ['2026-12-13'], days as never, []);
    expect(w).toMatchObject({ plannedKm: 0, sessions: 0, done: 0, doneKm: 0 });
  });
});

// ── The route ────────────────────────────────────────────────────────────────

describe('GET /api/coach/athlete/[id]/month', () => {
  it('gates, flags, validates and scopes', async () => {
    vi.resetModules();
    const state = { denied: null as Response | null, flag: true, scope: new Set([A]) as Set<string> | null, scopeDown: false };
    const compute = vi.fn(async () => ({ month: '2026-12', weeks: [] }));
    vi.doMock('@/lib/auth/self-or-staff', () => ({
      requireStaffCaller: async () => ({ denied: state.denied, caller: { athleteId: 'coach-1', isStaff: true, isSuperUser: false, role: 'academy_coach', roles: [] } }),
    }));
    vi.doMock('@/lib/features/server', () => ({ isFeatureEnabled: async (k: string) => k === 'coach_runner_month' && state.flag }));
    vi.doMock('@/lib/academy/staff-scope', () => ({ staffAthleteScope: async () => { if (state.scopeDown) throw new Error('down'); return state.scope; } }));
    vi.doMock('@/lib/coach/runner-month', async (orig) => ({ ...(await orig<object>()), computeRunnerMonth: compute }));
    const { GET } = await import('@/app/api/coach/athlete/[id]/month/route');
    const call = (id: string, q = '') => GET(new Request(`https://x.test/api/coach/athlete/${id}/month${q}`), { params: Promise.resolve({ id }) });

    // A plain member: requireStaffCaller refuses.
    state.denied = new Response('no', { status: 403 });
    expect((await call(A)).status).toBe(403);
    state.denied = null;

    state.flag = false;
    expect((await call(A)).status).toBe(404);
    state.flag = true;

    expect((await call(A, '?month=2026-13')).status).toBe(400);
    expect((await call(A, '?month=12-2026')).status).toBe(400);
    expect((await call('a;b')).status).toBe(400);

    // Out of the academy coach's scope: refused before any read of that runner.
    expect((await call(B, '?month=2026-12')).status).toBe(403);
    expect(compute).not.toHaveBeenCalled();

    const ok = await call(A, '?month=2026-12');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('private, no-store');
    expect(compute).toHaveBeenCalledWith(expect.anything(), { athleteId: A, month: '2026-12', scope: state.scope });

    // Whose month they may see, or the month itself, was not read: an error, not "not yours" and not an empty month.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    state.scopeDown = true;
    expect((await call(A)).status).toBe(500);
    state.scopeDown = false;
    compute.mockRejectedValueOnce(new Error('down'));
    expect((await call(A)).status).toBe(500);

    compute.mockResolvedValueOnce(null as never);
    expect((await call(A)).status).toBe(404);
  });
});
