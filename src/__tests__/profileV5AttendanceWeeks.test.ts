import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { attendanceSeries, attendanceWeekStarts, attendanceWeeksParam } from '@/lib/profile/attendance-weeks';
import { COACH_ID } from '@/lib/constants';
import { israelToday, planWeekStartOf } from '@/lib/utils';

/** Profile v5 (45.5), סקירה "הגעה לאימונים": attended / planned per plan week (HANDOFF §5). */

// The real self-or-staff gate runs; only the session and the DB are faked.
let user: Record<string, unknown> | null = null;
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => (user ? { ok: true, user } : { ok: false, status: 401, error: 'Missing bearer token' }),
  authError: (r: { status: number; error: string }) => Response.json({ error: r.error }, { status: r.status }),
}));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
const member = (athleteId: string) => ({ email: `${athleteId}@x`, isSuperUser: false, canApprove: false, isStaff: false, athleteId, role: 'runner', isCoreRunner: false });
const SELF = member('a1');
const OTHER = member('a2');
const STAFF = { ...member('c1'), role: 'coach', isStaff: true };

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/plans/scope-server', () => ({
  ownPlanRowsCount: async () => true,
  academyOnlyReader: async () => false,
  withoutOwnRows: <T,>(rows: T[]) => rows,
}));
vi.mock('@/lib/groups/pack-history', () => ({ loadPackLanes: async () => () => 2 }));

const { GET } = await import('@/app/api/athletes/[id]/attendance-weeks/route');
const call = (query = '', id = 'a1') =>
  GET(new Request(`http://x/api/athletes/${id}/attendance-weeks${query}`, { headers: { authorization: 'Bearer t' } }), { params: Promise.resolve({ id }) });

const days = (n: number) => ({ workouts: Array.from({ length: n }, (_, d) => ({ dayOfWeek: d, name: `Easy run ${d}`, steps: [], distanceMinKm: 8, distanceMaxKm: 8 })) });
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

beforeEach(() => {
  user = null;
  db = createMemoryDb({
    schema: {
      weekly_plans: ['id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'athlete_id', 'coach_id'],
      activity_plan_matches: ['athlete_id', 'weekly_plan_id', 'workout_key'],
    },
  });
});

describe('attendanceSeries', () => {
  const cur = '2026-12-13';
  it('range is the last N Sundays, oldest first, after the previous window', () => {
    const s = attendanceWeekStarts(cur, 4);
    expect(s).toHaveLength(8);
    expect(s[7]).toBe(cur);
    expect(s[4]).toBe('2026-11-22');
  });
  it('pct per week, attended capped at planned, no plan = null and not averaged, partial week not averaged', () => {
    const planned = new Map([['2026-11-22', 5], ['2026-11-29', 4], ['2026-12-06', 0], ['2026-12-13', 5]]);
    const attended = new Map([['2026-11-22', 4], ['2026-11-29', 9], ['2026-12-13', 1]]);
    const r = attendanceSeries({ currentWeek: cur, weeks: 4, planned, attended });
    expect(r.series.map((w) => w.pct)).toEqual([80, 100, null, 20]);
    expect(r.series[1].attended).toBe(4);
    expect(r.series[3].partial).toBe(true);
    expect(r.averagePct).toBe(90);
    expect(r.previousAveragePct).toBeNull();
  });
  it('the previous window averages on its own', () => {
    const planned = new Map([['2026-11-15', 5]]);
    const attended = new Map([['2026-11-15', 3]]);
    expect(attendanceSeries({ currentWeek: cur, weeks: 4, planned, attended }).previousAveragePct).toBe(60);
  });
  it('weeks param: 4/12/26, else 12', () => {
    expect([4, 12, 26].map((w) => attendanceWeeksParam(String(w)))).toEqual([4, 12, 26]);
    expect(attendanceWeeksParam('52')).toBe(12);
    expect(attendanceWeeksParam(null)).toBe(12);
  });
});

describe('GET /api/athletes/[id]/attendance-weeks', () => {
  const seed = () => {
    const last = addDays(planWeekStartOf(israelToday()), -7);
    db.tables.weekly_plans.push(
      { id: 'p1', week_start_date: last, parsed_workouts: days(5), status: 'pushed', created_at: '2026-01-01', athlete_id: null, coach_id: COACH_ID },
      { id: 'pd', week_start_date: addDays(last, -7), parsed_workouts: days(5), status: 'draft', created_at: '2026-01-01', athlete_id: null, coach_id: COACH_ID },
    );
    db.tables.activity_plan_matches.push(
      { athlete_id: 'a1', weekly_plan_id: 'p1', workout_key: 'k1' },
      { athlete_id: 'a1', weekly_plan_id: 'p1', workout_key: 'k2' },
      { athlete_id: 'a2', weekly_plan_id: 'p1', workout_key: 'k3' },
    );
    return last;
  };

  it('self: 200, own matches only, drafts are no plan', async () => {
    user = SELF;
    const last = seed();
    const res = await call('?weeks=4');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.series).toHaveLength(4);
    const w = body.series.find((x: { weekStart: string }) => x.weekStart === last);
    expect(w).toMatchObject({ planned: 5, attended: 2, pct: 40, partial: false });
    expect(body.series.find((x: { weekStart: string }) => x.weekStart === addDays(last, -7)).pct).toBeNull();
    expect(body.averagePct).toBe(40);
  });
  it('staff: 200', async () => {
    user = STAFF; seed();
    expect((await call()).status).toBe(200);
  });
  it('another member: 403, nothing read', async () => {
    user = OTHER; seed();
    expect((await call()).status).toBe(403);
    expect(db.log).toEqual([]);
  });
  it('signed out: 401', async () => {
    expect((await call()).status).toBe(401);
  });
});
