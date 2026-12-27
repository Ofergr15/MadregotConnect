import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { attendanceSeries, attendanceWeekStarts, attendanceWeeksParam } from '@/lib/profile/attendance-weeks';
import { COACH_ID } from '@/lib/constants';
import { israelToday, planWeekStartOf } from '@/lib/utils';
import { clearYouthCache } from '@/lib/youth/world';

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

/** The first week of the rule (lib/plans/club-week-from.ts): long ago, but where a test sets it. */
let ruleFrom: string | null = '2000-01-02';
vi.mock('@/lib/plans/club-week-from', () => ({ get CLUB_WEEK_RULE_FROM() { return ruleFrom; } }));

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/plans/scope-server', async (orig) => ({
  ...(await orig<object>()),
  ownPlanRowsCount: async () => true,
  withoutOwnRows: <T,>(rows: T[]) => rows,
}));
vi.mock('@/lib/groups/pack-history', async (orig) => ({ ...(await orig<object>()), loadPackLanes: async () => () => 2 }));

const { GET } = await import('@/app/api/athletes/[id]/attendance-weeks/route');
const call = (query = '', id = 'a1') =>
  GET(new Request(`http://x/api/athletes/${id}/attendance-weeks${query}`, { headers: { authorization: 'Bearer t' } }), { params: Promise.resolve({ id }) });

const days = (n: number) => ({ workouts: Array.from({ length: n }, (_, d) => ({ dayOfWeek: d, name: `Easy run ${d}`, steps: [], distanceMinKm: 8, distanceMaxKm: 8 })) });
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

let failing: string | null = null;
let failingColumns: string | null = null;
beforeEach(() => {
  user = null;
  ruleFrom = '2000-01-02';
  clearYouthCache();
  failing = null;
  failingColumns = null;
  db = createMemoryDb({
    fail: (q) => (q.table === failing || (failingColumns && q.columns?.includes(failingColumns)) ? { code: '57014', message: 'timeout' } : null),
    schema: {
      athletes: ['id', 'is_academy', 'group_id', 'is_youth', 'approved_at', 'created_at'],
      athlete_pack_history: ['athlete_id', 'group_id', 'from_date', 'created_at'],
      weekly_plans: ['id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'athlete_id', 'coach_id'],
      activity_plan_matches: ['athlete_id', 'weekly_plan_id', 'workout_key'],
    },
  });
  db.tables.athletes.push({ id: 'a1', is_academy: false, group_id: 'g2', is_youth: false });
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
  it("a past week is judged by the pack of that week, not by today's", async () => {
    user = SELF;
    const last = seed();
    const week = async () => (await (await call('?weeks=4')).json()).series.find((x: { weekStart: string }) => x.weekStart === last);
    const moved = (from: string, to: string | null) => {
      Object.assign(db.tables.athletes[0], { is_academy: true, group_id: to });
      db.tables.athlete_pack_history = [
        { athlete_id: 'a1', group_id: from, from_date: '2000-01-01', created_at: '2026-01-01' },
        { athlete_id: 'a1', group_id: to, from_date: addDays(last, 7), created_at: '2026-01-02' },
      ];
    };
    // Left the pack this week: last week was still the club's.
    moved('g2', null);
    expect(await week()).toMatchObject({ planned: 5, attended: 2, pct: 40 });
  });
  describe.each([['before the rule\'s first week', false], ['with no first week set', true]])('a week %s keeps the percentage it was shown with: by today\'s pack', (_when, unset) => {
    const week = async (group_id: string | null, was: string | null, more: object = {}) => {
      user = SELF;
      const last = seed();
      ruleFrom = unset ? null : addDays(last, 7);
      Object.assign(db.tables.athletes[0], { is_academy: true, group_id, ...more });
      if (was !== group_id) db.tables.athlete_pack_history = [
        { athlete_id: 'a1', group_id: was, from_date: '2000-01-01', created_at: '2026-01-01' },
        { athlete_id: 'a1', group_id, from_date: addDays(last, 7), created_at: '2026-01-02' },
      ];
      return (await (await call('?weeks=4')).json()).series.find((x: { weekStart: string }) => x.weekStart === last);
    };
    it('in a pack now and not then: the week stays', async () => expect(await week('g2', null)).toMatchObject({ planned: 5, attended: 2, pct: 40 }));
    it('no pack now, one then: still none', async () => expect(await week(null, 'g2')).toMatchObject({ planned: 0, pct: null }));
    it('never a pack: still none, and no week of the club comes back', async () => expect(await week(null, null)).toMatchObject({ planned: 0, pct: null }));
    it('a youth: still none', async () => expect(await week('g2', 'g2', { is_youth: true })).toMatchObject({ planned: 0, pct: null }));
  });

  it('from the rule on, in a pack now and not when the week started: that week is not theirs', async () => {
    user = SELF;
    const last = seed();
    Object.assign(db.tables.athletes[0], { is_academy: true, group_id: 'g2' });
    db.tables.athlete_pack_history = [
      { athlete_id: 'a1', group_id: null, from_date: '2000-01-01', created_at: '2026-01-01' },
      { athlete_id: 'a1', group_id: 'g2', from_date: addDays(last, 7), created_at: '2026-01-02' },
    ];
    expect((await (await call('?weeks=4')).json()).series.find((x: { weekStart: string }) => x.weekStart === last)).toMatchObject({ planned: 0, pct: null });
  });

  describe('somebody who joined lately', () => {
    // Two weeks of five training days (Sunday to Thursday); Sunday and Tuesday were run in both.
    const joined = (approved_at: string | null, created_at = approved_at) => {
      user = SELF;
      const before = addDays(last, -7);
      for (const [id, week] of [['p1', last], ['p0', before]]) {
        db.tables.weekly_plans.push({ id, week_start_date: week, parsed_workouts: days(5), status: 'pushed', created_at: '2026-01-01', athlete_id: null, coach_id: COACH_ID });
        for (const d of [0, 2]) db.tables.activity_plan_matches.push({ athlete_id: 'a1', weekly_plan_id: id, workout_key: `day-${d}-part-1-main` });
      }
      Object.assign(db.tables.athletes[0], { approved_at, created_at });
      return { before };
    };
    const read = async () => {
      const body = await (await call('?weeks=4')).json();
      expect(body.series).toHaveLength(4);
      return { of: (week: string) => body.series.find((x: { weekStart: string }) => x.weekStart === week), average: body.averagePct };
    };
    const last = addDays(planWeekStartOf(israelToday()), -7);

    it('a week that ended before is no plan; the week of joining counts from that day on, and an earlier workout they did', async () => {
      const { before } = joined(`${addDays(last, 1)}T09:00:00Z`); // its Monday
      const r = await read();
      expect(r.of(before)).toMatchObject({ planned: 0, attended: 0, pct: null });
      expect(r.of(last)).toMatchObject({ planned: 5, attended: 2, pct: 40 }); // Sunday's was done
      expect(r.average).toBe(40);
      db.tables.activity_plan_matches = db.tables.activity_plan_matches.filter((m) => m.workout_key !== 'day-0-part-1-main');
      expect((await read()).of(last)).toMatchObject({ planned: 4, attended: 1, pct: 25 });
    });
    it('no approval stored: the day the account was made', async () => {
      const { before } = joined(null, `${addDays(last, 1)}T09:00:00Z`);
      const r = await read();
      expect(r.of(before).pct).toBeNull();
      expect(r.of(last)).toMatchObject({ planned: 5, attended: 2 });
    });
    it('a member from before, or a join day that could not be read: every week as it was', async () => {
      const { before } = joined('2025-01-01T09:00:00Z');
      expect((await read()).of(before)).toMatchObject({ planned: 5, attended: 2, pct: 40 });
      // Approved again this month: every week as it was.
      Object.assign(db.tables.athletes[0], { approved_at: `${addDays(last, 1)}T09:00:00Z` });
      expect((await read()).of(before)).toMatchObject({ planned: 5, attended: 2, pct: 40 });
      Object.assign(db.tables.athletes[0], { created_at: `${addDays(last, 1)}T09:00:00Z` });
      vi.spyOn(console, 'error').mockImplementation(() => {});
      failingColumns = 'approved_at';
      const r = await read();
      expect(r.of(before)).toMatchObject({ planned: 5, attended: 2, pct: 40 });
      expect(r.of(last)).toMatchObject({ planned: 5, attended: 2, pct: 40 });
      vi.restoreAllMocks();
    });
  });
  it("the runner could not be read: an error, not a week that may not be theirs", async () => {
    user = SELF; seed();
    failing = 'athletes';
    expect((await call()).status).toBe(500);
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
