import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { getActivityWeekStart, planWeekStartOf } from '@/lib/utils';

/**
 * GET /api/feed/highlight: the km (`weekStart`) and the target (`planWeek`) cover the SAME
 * Sunday–Saturday week. Until 2026-11-17 the km were cut on the Monday activity week; a
 * mismatch type-checks and fails silently (0 km, or another week's target), so these cases
 * read the numbers off the response. feedHighlightWeekStart.test.ts pins the query bounds.
 */

type Row = Record<string, unknown>;
let runs: Row[] = [];
let plans: Row[] = [];
let athlete: Row = {};
/** The read that fails: the runner's own weeks, the club's, or the runner's row. */
let down: { what: 'own' | 'club' | 'runner'; code: string } | null = null;

vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({ ok: true, user: { athleteId: 'a1' } }),
  authError: () => new Response('{}', { status: 401 }),
}));
vi.mock('@/lib/plans/scope-server', () => ({ youthPlanReader: async () => false }));
vi.mock('@/lib/plans/match-athlete-activities', () => ({ groupNumberForAthlete: async () => 1 }));
// Applies the filters for real: a key from the wrong week matches nothing, as in Postgres.
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      const tables: Record<string, Row[]> = { athlete_activities: runs, weekly_plans: plans, athletes: [athlete] };
      let rows = tables[table] ?? [];
      let what = table === 'athletes' ? 'runner' : '';
      const keep = (f: (r: Row) => boolean) => { rows = rows.filter(f); return chain; };
      const answer = (data: unknown) => (down && what === down.what ? { data: null, error: { code: down.code, message: 'down' } } : { data, error: null });
      const chain = {
        select: () => chain,
        order: () => chain,
        eq: (k: string, v: unknown) => { if (table === 'weekly_plans' && k === 'athlete_id') what = 'own'; return keep((r) => r[k] === v); },
        is: (k: string, v: unknown) => { if (table === 'weekly_plans') what = 'club'; return keep((r) => (r[k] ?? null) === v); },
        gte: (k: string, v: string) => keep((r) => String(r[k]) >= v),
        lte: (k: string, v: string) => keep((r) => String(r[k]) <= v),
        lt: (k: string, v: string) => keep((r) => String(r[k]) < v),
        maybeSingle: () => Promise.resolve(answer(rows[0] ?? null)),
        then: (ok: (v: unknown) => unknown) => Promise.resolve(answer(rows)).then(ok),
      };
      return chain;
    },
  }),
}));

const { GET } = await import('@/app/api/feed/highlight/route');
const week = async () =>
  (await (await GET(new Request('https://example.test/api/feed/highlight'))).json()).highlight?.week;

const run = (day: string, km: number, time = '07:00:00'): Row => ({
  athlete_id: 'a1', activity_type: 'running', start_time: `${day}T${time}+00:00`, distance: km * 1000, duration: km * 300,
});
const plan = (weekStart: string, km: number, over: Row = {}): Row => ({
  week_start_date: weekStart, coach_id: COACH_ID, athlete_id: null, status: 'pushed',
  parsed_workouts: { workouts: [{ dayOfWeek: 2, name: 'Run', steps: [], distanceMinKm: km, distanceMaxKm: km }] },
  ...over,
});

const WED = '2026-09-23T09:00:00Z';
const SUN = '2026-09-20T09:00:00Z';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(WED));
  down = null;
  athlete = { id: 'a1', is_academy: false, group_id: 'g1' };
  runs = [run('2026-09-19', 5), run('2026-09-20', 10), run('2026-09-21', 8)];
  // 2026-09-14 and 2026-09-21 are Monday keys: no real plan has one, so a target of 98/99
  // means the plan was looked up by the activity week.
  plans = [
    plan('2026-09-13', 30), plan('2026-09-14', 98), plan('2026-09-20', 50),
    plan('2026-09-21', 99), plan('2026-09-27', 70),
  ];
});
afterEach(() => vi.useRealTimers());

describe('GET /api/feed/highlight: km and target share the plan week', () => {
  it('midweek: the km start on the plan Sunday, not the activity Monday', async () => {
    expect(getActivityWeekStart(new Date('2026-09-23T12:00:00'))).toBe('2026-09-21');
    expect(await week()).toEqual({
      weekStart: '2026-09-20', km: 18, targetMin: 50, targetMax: 50,
      dailyKm: [10, 8, 0, 0, 0, 0, 0], daysElapsed: 4,
    });
  });

  it('on Sunday, when the two anchors are furthest apart, both halves are on the new week', async () => {
    vi.setSystemTime(new Date(SUN));
    runs = [run('2026-09-15', 12), run('2026-09-20', 10)];
    expect(getActivityWeekStart(new Date('2026-09-20T12:00:00'))).toBe('2026-09-14');
    expect(await week()).toMatchObject({
      weekStart: '2026-09-20', km: 10, targetMin: 50, targetMax: 50, daysElapsed: 1,
    });
  });

  it('Saturday night stays on the closing week, though the dashboard already previews the next', async () => {
    vi.setSystemTime(new Date('2026-09-26T18:30:00Z')); // Sat 21:30 in Israel
    runs = [run('2026-09-20', 10), run('2026-09-26', 20, '21:00:00')];
    expect(await week()).toMatchObject({
      weekStart: '2026-09-20', km: 30, targetMin: 50, dailyKm: [10, 0, 0, 0, 0, 0, 20], daysElapsed: 7,
    });
  });

  it('the padded read does not leak the neighbouring days into the km', async () => {
    runs = [
      run('2026-09-19', 5, '23:59:00'), run('2026-09-20', 1, '00:00:00'),
      run('2026-09-26', 2, '23:59:00'), run('2026-09-27', 7, '00:00:00'),
    ];
    expect(await week()).toMatchObject({ km: 3, dailyKm: [1, 0, 0, 0, 0, 0, 2] });
  });

  it("a trainee's own week wins over the club's, looked up by the same Sunday", async () => {
    athlete = { id: 'a1', is_academy: true, group_id: 'g1' };
    plans.push(plan('2026-09-20', 42, { athlete_id: 'a1' }), plan('2026-09-21', 97, { athlete_id: 'a1' }));
    expect(await week()).toMatchObject({ weekStart: '2026-09-20', km: 18, targetMin: 42, targetMax: 42 });
  });

  it("an academy-only trainee never gets the club's week as their target: their own, or none", async () => {
    athlete = { id: 'a1', is_academy: true, group_id: null };
    expect(await week()).toMatchObject({ km: 18, targetMin: 0, targetMax: 0 });
    plans.push(plan('2026-09-20', 42, { athlete_id: 'a1' }));
    expect(await week()).toMatchObject({ targetMin: 42, targetMax: 42 });
    // In the academy and in a pack: the club's week is theirs.
    plans.pop();
    athlete = { id: 'a1', is_academy: true, group_id: 'g1' };
    expect(await week()).toMatchObject({ targetMin: 50, targetMax: 50 });
  });

  it("no plan for this week: km with no target, never a neighbouring week's", async () => {
    plans = plans.filter((p) => p.week_start_date !== planWeekStartOf(new Date(WED)));
    expect(await week()).toMatchObject({ weekStart: '2026-09-20', km: 18, targetMin: 0, targetMax: 0 });
  });

  describe('a read that failed', () => {
    const trainee = () => {
      athlete = { id: 'a1', is_academy: true, group_id: null };
      plans.push(plan('2026-09-20', 42, { athlete_id: 'a1' }));
    };
    const fail = (what: 'own' | 'club' | 'runner', code = '57014') => { down = { what, code }; };
    const NO_TARGET = { weekStart: '2026-09-20', km: 18, targetMin: 0, targetMax: 0, dailyKm: [10, 8, 0, 0, 0, 0, 0], daysElapsed: 4 };

    it("their own week: the km with no target, never the club's as theirs", async () => {
      athlete = { id: 'a1', is_academy: true, group_id: 'g1' };
      plans.push(plan('2026-09-20', 42, { athlete_id: 'a1' }));
      expect(await week()).toMatchObject({ targetMin: 42, targetMax: 42 });
      fail('own');
      expect(await week()).toEqual(NO_TARGET);
    });

    it("the runner's row, and no week of their own: whether the club's is theirs is not known", async () => {
      athlete = { id: 'a1', is_academy: true, group_id: null };
      expect(await week()).toEqual(NO_TARGET);
      fail('runner');
      expect(await week()).toEqual(NO_TARGET);
    });

    it('a read their own week does not need changes nothing', async () => {
      trainee();
      for (const what of ['club', 'runner'] as const) {
        fail(what);
        expect(await week()).toMatchObject({ km: 18, targetMin: 42, targetMax: 42 });
      }
    });

    it("no athlete_id column yet: nobody has a week of their own, and the club's is the target", async () => {
      fail('own', '42703');
      expect(await week()).toMatchObject({ km: 18, targetMin: 50, targetMax: 50 });
    });
  });
});
