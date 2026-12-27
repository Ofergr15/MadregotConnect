import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { addDaysToDateStr } from '@/lib/utils';

/**
 * TP §2 rank 6 — lib/coach/alerts (against the in-memory PostgREST stand-in) and
 * GET /api/coach/alerts (gate, flag, scope, and who may see health data).
 * `computeQuiet` is stubbed: its rule is pinned by coachQuietRoute.test.ts.
 *
 * Fixed clock: Wednesday 2026-12-16, noon in Israel. Plan week 12-13, sessions Sun/Mon/Wed/Thu.
 */

const SCHEMA = {
  athletes: ['id', 'coach_id', 'name', 'avatar_url', 'group_id', 'is_academy', 'created_at', 'status', 'approved', 'role', 'availability', 'availability_set_by', 'availability_since', 'approved_at', 'garmin_auth'],
  groups: ['id', 'name'],
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'created_at', 'status'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'moving_duration', 'average_pace', 'average_hr', 'activity_type', 'source'],
  activity_plan_matches: ['athlete_id', 'weekly_plan_id', 'workout_key', 'activity_id'],
  workout_deliveries: ['id', 'athlete_id', 'workout_date', 'status', 'workout_key'],
  athlete_wellness: ['athlete_id', 'date', 'sleep_seconds', 'resting_hr'],
};

SCHEMA.athletes.push('strava_auth');
let mem = createMemoryDb({ schema: SCHEMA });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
let quiet: Array<{ id: string; name: string; squad: number | null; lastRun: string | null; daysSince: number | null }> = [];
vi.mock('@/lib/coach/quiet', () => ({
  computeQuiet: async (_db: unknown, o: { days: number }) => ({ today: '2026-12-16', days: o.days, availabilityAvailable: true, quiet }),
}));

const { computeCoachAlerts, HEALTH_ALERTS_ON, healthAlerts, watchAlert } = await import('@/lib/coach/alerts');

const NOW = new Date('2026-12-16T10:00:00Z');
const TODAY = '2026-12-16';
const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'aaaaaaaa-0000-4000-8000-000000000002';
const C = 'aaaaaaaa-0000-4000-8000-000000000003';

const easy = (dayOfWeek: number, name: string, km = 10) => ({
  dayOfWeek, name, distanceMinKm: km, distanceMaxKm: km,
  steps: [{ type: 'active', durationType: 'distance', durationValue: km * 1000 }],
});
const athlete = (id: string, over: Record<string, unknown> = {}) => ({
  id, coach_id: COACH_ID, name: `Runner ${id.slice(-1)}`, avatar_url: null, group_id: 'g1', is_academy: false,
  created_at: '2026-01-01T00:00:00Z', status: 'active', approved: true, role: 'athlete', availability: 'active', availability_set_by: null,
  garmin_auth: 'enc:xyz', ...over,
});
/** 20 ordinary nights before today (7 h, RHR 50), then this morning's. */
const nights = (id: string, morning: { sleep: number; rhr: number }) => [
  ...Array.from({ length: 20 }, (_, i) => ({ athlete_id: id, date: addDaysToDateStr(TODAY, -(i + 1)), sleep_seconds: 7 * 3600, resting_hr: 50 })),
  { athlete_id: id, date: TODAY, sleep_seconds: morning.sleep, resting_hr: morning.rhr },
];

beforeEach(() => {
  mem = createMemoryDb({ schema: SCHEMA });
  quiet = [];
  mem.tables.groups.push({ id: 'g1', name: 'Group 1' });
  mem.tables.weekly_plans.push({
    id: 'p1', coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-12-13',
    parsed_workouts: { workouts: [easy(0, 'Sun'), easy(1, 'Mon'), easy(3, 'Wed easy'), easy(4, 'Thu tempo')] }, created_at: '2026-12-01T00:00:00Z', status: 'pushed',
  });
});

const all = { scope: null, healthIds: null, health: 'all' as const, noRunDays: 3, now: NOW };

describe('computeCoachAlerts', () => {
  it('no run in N days comes from the quiet list, scoped, active runners only', async () => {
    mem.tables.athletes.push(athlete(A), athlete(B), athlete(C, { availability: 'injured' }));
    mem.tables.workout_deliveries.push(
      ...[A, B, C].flatMap((id) => [{ id: `d-${id}-1`, athlete_id: id, workout_date: TODAY, status: 'success' }, { id: `d-${id}-2`, athlete_id: id, workout_date: '2026-12-17', status: 'success' }]),
    );
    quiet = [
      { id: A, name: 'Runner 1', squad: 1, lastRun: '2026-12-10', daysSince: 6 },
      { id: B, name: 'Runner 2', squad: 1, lastRun: null, daysSince: null },
    ];
    const out = await computeCoachAlerts(mem.client, { ...all, scope: new Set([A, C]) });
    expect(out.runners.map((r) => [r.id, r.alerts])).toEqual([[A, [{ kind: 'noRun', lastRun: '2026-12-10', daysSince: 6 }]]]);
    expect(out.counts).toMatchObject({ noRun: 1, notOnWatch: 0 });
    expect(JSON.stringify(mem.log).includes(B)).toBe(false);
  });

  it('nothing connected and nothing logged: named as not connected, never as "did not run"', async () => {
    const none = { garmin_auth: null, strava_auth: null };
    const D = 'aaaaaaaa-0000-4000-8000-000000000004';
    // A: nothing at all. B: logs by hand, last on 12-10. C: Strava. D: nothing, injured.
    mem.tables.athletes.push(athlete(A, none), athlete(B, none), athlete(C, { ...none, strava_auth: 'enc:s' }), athlete(D, { ...none, availability: 'injured' }));
    mem.tables.athlete_activities.push({ id: 'm1', athlete_id: B, start_time: '2026-12-10T06:00:00Z', distance: 5000, duration: 1800, moving_duration: null, average_pace: null, average_hr: null, activity_type: 'running', source: 'manual' });
    quiet = [A, B, C].map((id) => ({ id, name: `Runner ${id.slice(-1)}`, squad: 1, lastRun: id === B ? '2026-12-10' : null, daysSince: id === B ? 6 : null }));
    const out = await computeCoachAlerts(mem.client, { ...all, health: 'none', healthIds: new Set() });
    expect(out.runners.map((r) => [r.id, r.alerts.map((a) => a.kind)])).toEqual([[B, ['noRun']], [C, ['noRun']]]);
    expect(out.counts.noRun).toBe(2);
    expect(out.notConnected).toEqual([{ id: A, name: 'Runner 1' }]);
  });

  it('not on the watch: today\'s session while not run, else tomorrow\'s; no Garmin, no judgement', async () => {
    mem.tables.athletes.push(athlete(A), athlete(B, { garmin_auth: null }), athlete(C));
    // A: nothing delivered → today's "Wed easy". C ran today, tomorrow is not delivered → "Thu tempo".
    mem.tables.athlete_activities.push({ id: 'r1', athlete_id: C, start_time: `${TODAY}T06:00:00Z`, distance: 10000, duration: 3000, moving_duration: null, average_pace: 300, average_hr: null, activity_type: 'running', source: 'garmin' });
    const out = await computeCoachAlerts(mem.client, all);
    const by = new Map(out.runners.map((r) => [r.id, r.alerts]));
    expect(by.get(A)).toEqual([{ kind: 'notOnWatch', date: TODAY, workout: 'Wed easy' }]);
    expect(by.get(C)).toEqual([{ kind: 'notOnWatch', date: '2026-12-17', workout: 'Thu tempo' }]);
    expect(by.has(B)).toBe(false);
    // The credential is filtered on, never selected.
    expect(mem.log.filter((l) => l.table === 'athletes').every((l) => !String(l.columns).includes('garmin_auth'))).toBe(true);
  });

  it('a rest row is never on a watch, so it is not missing from one', async () => {
    mem.tables.athletes.push(athlete(A));
    const week = mem.tables.weekly_plans[0].parsed_workouts as { workouts: Array<{ dayOfWeek: number }> };
    week.workouts = [{ dayOfWeek: 3, name: 'מנוחה', steps: [] }, easy(4, 'Thu tempo')] as never;
    expect((await computeCoachAlerts(mem.client, all)).runners[0].alerts).toEqual([{ kind: 'notOnWatch', date: '2026-12-17', workout: 'Thu tempo' }]);
  });

  it('a draft week is not missing from the watch', async () => {
    mem.tables.athletes.push(athlete(A));
    mem.tables.weekly_plans[0].status = 'draft';
    const out = await computeCoachAlerts(mem.client, all);
    expect(out.runners).toEqual([]);
  });

  it('a confirmed delivery clears it', async () => {
    mem.tables.athletes.push(athlete(A));
    mem.tables.workout_deliveries.push({ id: 'd1', athlete_id: A, workout_date: TODAY, status: 'success' });
    const out = await computeCoachAlerts(mem.client, all);
    expect(out.runners).toEqual([]);
  });

  it('a library workout sent to the pack does not clear it: the day\'s own is still missing', async () => {
    mem.tables.athletes.push(athlete(A));
    mem.tables.workout_deliveries.push({ id: 'd1', athlete_id: A, workout_date: TODAY, status: 'success', workout_key: `pack:lib:${TODAY}` });
    expect((await computeCoachAlerts(mem.client, all)).runners.map((r) => r.alerts)).toEqual([[{ kind: 'notOnWatch', date: TODAY, workout: 'Wed easy' }]]);
  });

  it('sleep and resting HR: only for the runners the caller may read health data of', async () => {
    mem.tables.athletes.push(athlete(A, { garmin_auth: null }), athlete(B, { garmin_auth: null }));
    mem.tables.athlete_wellness.push(...nights(A, { sleep: 5 * 3600, rhr: 60 }), ...nights(B, { sleep: 5 * 3600, rhr: 60 }));
    const mine = await computeCoachAlerts(mem.client, { ...all, health: 'trainees', healthIds: new Set([A]) });
    expect(mine.runners.map((r) => r.id)).toEqual([A]);
    expect(mine.runners[0].alerts.map((a) => a.kind)).toEqual(['sleepLow', 'rhrHigh']);
    expect(mine.runners[0].alerts[1]).toMatchObject({ verdict: 'high', bpm: 60, hi: 50 });
    // Wellness was never read for B.
    const wl = mem.log.filter((l) => l.table === 'athlete_wellness');
    expect(JSON.stringify(wl).includes(B)).toBe(false);

    mem.log.length = 0;
    const none = await computeCoachAlerts(mem.client, { ...all, health: 'none', healthIds: new Set() });
    expect(none.runners).toEqual([]);
    expect(mem.log.some((l) => l.table === 'athlete_wellness')).toBe(false);
  });
});

describe('healthAlerts / watchAlert (pure)', () => {
  it('a long night and a low RHR are good news, never an alert', () => {
    const n = nights(A, { sleep: 9 * 3600, rhr: 44 }).map(({ athlete_id: _a, ...x }) => x);
    expect(healthAlerts(n, TODAY)).toEqual([]);
  });
  it('while the range is being learned there is no verdict', () => {
    const n = nights(A, { sleep: 3.5 * 3600, rhr: 70 }).slice(10).map(({ athlete_id: _a, ...x }) => x);
    expect(healthAlerts(n, TODAY)).toEqual([]);
  });
  it('an optional session is not expected on the watch', () => {
    expect(watchAlert([{ date: TODAY, name: 'opt', completed: false, optional: true }], new Set(), TODAY)).toBeNull();
  });
});

// ── The route ────────────────────────────────────────────────────────────────

describe('GET /api/coach/alerts', () => {
  async function load(caller: Record<string, unknown>, opts: { flag?: boolean; trainees?: string[]; healthOn?: boolean } = {}) {
    vi.resetModules();
    const compute = vi.fn(async () => ({ runners: [] }));
    vi.doMock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller }) }));
    vi.doMock('@/lib/features/server', () => ({ isFeatureEnabled: async (k: string) => k === 'coach_alerts' && opts.flag !== false }));
    vi.doMock('@/lib/academy/staff-scope', () => ({ staffAthleteScope: async () => new Set(['s1']) }));
    vi.doMock('@/lib/academy/trainee-coaches', () => ({ traineeIdsOfCoach: async () => opts.trainees ?? [] }));
    vi.doMock('@/lib/coach/alerts', async (orig) => ({ ...(await orig<object>()), computeCoachAlerts: compute, ...(opts.healthOn ? { HEALTH_ALERTS_ON: true } : {}) }));
    const { GET } = await import('@/app/api/coach/alerts/route');
    return { GET, compute };
  }
  const req = (q = '') => new Request(`https://x.test/api/coach/alerts${q}`);
  const coach = { athleteId: 'c1', isStaff: true, isSuperUser: false, role: 'coach', roles: ['coach'] };

  it('404 while the flag is off; 400 on a bad days', async () => {
    const off = await load(coach, { flag: false });
    expect((await off.GET(req())).status).toBe(404);
    const on = await load(coach);
    expect((await on.GET(req('?days=0'))).status).toBe(400);
    expect((await on.GET(req('?days=abc'))).status).toBe(400);
    expect(on.compute).not.toHaveBeenCalled();
  });

  it('a club coach with no trainees gets no health data', async () => {
    const { GET, compute } = await load(coach);
    const r = await GET(req());
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    expect(compute).toHaveBeenCalledWith(expect.anything(), { scope: new Set(['s1']), health: 'none', healthIds: new Set(), noRunDays: 3 });
  });

  it('sleep and resting HR are off as shipped: asked for by no role, whoever calls', async () => {
    expect(HEALTH_ALERTS_ON).toBe(false);
    const off = { health: 'none', healthIds: new Set() };
    for (const c of [
      { ...coach, role: 'admin', roles: ['admin'] }, { ...coach, role: 'admin', roles: ['admin'], isSuperUser: true },
      { ...coach, role: 'runner', roles: ['runner', 'academy_manager'] }, { ...coach, role: 'academy_coach', roles: ['academy_coach'] }, coach,
    ]) {
      const { GET, compute } = await load(c, { trainees: ['t1'] });
      expect((await GET(req())).status).toBe(200);
      expect(compute, JSON.stringify(c.roles)).toHaveBeenCalledWith(expect.anything(), expect.objectContaining(off));
    }
  });

  it('turned on, an academy coach: their own trainees only', async () => {
    const { GET, compute } = await load({ ...coach, role: 'academy_coach', roles: ['academy_coach'] }, { trainees: ['t1', 't2'], healthOn: true });
    await GET(req('?days=5'));
    expect(compute).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ health: 'trainees', healthIds: new Set(['t1', 't2']), noRunDays: 5 }));
  });

  it('turned on, an admin or academy manager: everyone in scope', async () => {
    const { GET, compute } = await load({ ...coach, role: 'admin', roles: ['admin'] }, { healthOn: true });
    await GET(req());
    expect(compute).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ health: 'all', healthIds: null }));
  });
});
