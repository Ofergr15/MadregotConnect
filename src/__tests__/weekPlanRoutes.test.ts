import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { addDaysToDateStr } from '@/lib/utils';

/**
 * `week=plan`: every km route the app calls counts Sunday to Saturday (owner, 23.12.2026), and
 * says so with `weekStartsOn: "sunday"`. Without it the answer is byte for byte what it was: the
 * snapshots in the first block were WRITTEN BY the code before the change (87bdb3a49), by running
 * the first block of this file there. Never refresh them from a branch that touches these routes.
 *
 * The club, on Sunday 20.12.2026 at noon in Israel. Runner R: 12 km on Saturday 19.12 at 23:30 and
 * 18 km on Sunday 20.12 at 00:30. Those two runs are one Monday week (30 km) and two Sunday weeks.
 * The clock is UTC, as on the server: a week read off the server's date fails here.
 */
const originalTZ = process.env.TZ;
process.env.TZ = 'UTC';
afterAll(() => { process.env.TZ = originalTZ; });

const NOON = new Date('2026-12-20T10:00:00Z');
const JUST_AFTER_MIDNIGHT = new Date('2026-12-19T22:45:00Z');   // 00:45 on Sunday in Israel, still Saturday in UTC

const R = 'aaaaaaaa-0000-4000-8000-000000000001';
const S = 'aaaaaaaa-0000-4000-8000-000000000002';
const T = 'aaaaaaaa-0000-4000-8000-000000000003';
const G = 'bbbbbbbb-0000-4000-8000-000000000001';

const anyColumn = { includes: () => true } as unknown as string[];
const TABLES = ['athletes', 'groups', 'weekly_plans', 'athlete_activities', 'workout_feedback', 'activity_plan_matches',
  'workout_attendance', 'pack_attendance', 'pain_reports', 'event_registrations', 'signup_requests', 'store_orders', 'feed_items',
  'workout_feedback_messages', 'academy_trainee_reports', 'academy_workout_feedback', 'benchmark_results', 'workout_deliveries',
  'app_settings', 'push_subscriptions', 'athlete_devices', 'staff_bulk_message_log', 'athlete_pr_overrides', 'athlete_pr_exclusions', 'weekly_plan_versions'];
const schema = Object.fromEntries(TABLES.map((t) => [t, anyColumn]));
let mem = createMemoryDb({ schema });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));

const auth = vi.hoisted(() => ({ caller: {} as Record<string, unknown> }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: auth.caller }),
  requireStaffCaller: async () => ({ denied: null, caller: auth.caller }),
  requireStaff: async () => null,
  requireCallerForAthlete: async () => ({ denied: null, caller: auth.caller }),
  requireMember: async () => null,
}));
vi.mock('@/lib/features/server', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), isFeatureEnabled: async () => true,
}));

// `club_runs_once`: the club summary takes the second recording of one run off again.
const once = vi.hoisted(() => ({ on: false }));
vi.mock('@/lib/club/runs-once', () => ({ runsOnceOn: async () => once.on }));

// A real shared cache, by key parts + arguments, like Next's: this is what could mix the two weeks.
const cache = vi.hoisted(() => ({ store: new Map<string, string>() }));
vi.mock('next/cache', () => ({
  revalidateTag: () => {}, revalidatePath: () => {},
  unstable_cache: (fn: (...a: unknown[]) => Promise<unknown>, keys: string[] = []) => async (...a: unknown[]) => {
    const k = JSON.stringify([keys, a]);
    if (!cache.store.has(k)) cache.store.set(k, JSON.stringify(await fn(...a)));
    return JSON.parse(cache.store.get(k)!);
  },
}));

const run = (id: string, athlete_id: string, start_time: string, km: number) => ({
  id, athlete_id, start_time, distance: km * 1000, duration: km * 300, moving_duration: null, average_pace: 300, average_hr: null,
  activity_type: 'running', activity_name: 'run', source: 'garmin', laps: null, splits: null, executed_workout: null, elevation_gain: 0, calories: 0,
});
const person = (id: string, name: string) => ({
  id, coach_id: COACH_ID, name, avatar_url: null, group_id: G, is_academy: true, academy_joined_on: '2026-01-01', gender: 'male',
  created_at: '2026-01-01T00:00:00Z', status: 'active', approved: true, role: 'athlete', availability: 'active', notification_prefs: null,
});

function seed() {
  cache.store.clear();
  mem = createMemoryDb({ schema });
  mem.tables.groups.push({ id: G, name: 'קבוצה 1', coach_id: COACH_ID });
  mem.tables.athletes.push(person(R, 'Runner R'), person(S, 'Runner S'), person(T, 'Runner T'));
  mem.tables.weekly_plans.push({
    id: 'p1', coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-12-13', created_at: '2026-12-10T00:00:00Z', status: 'published',
    parsed_workouts: { workouts: [{ dayOfWeek: 6, name: 'Long', distanceMinKm: 12, distanceMaxKm: 12, steps: [{ type: 'active', durationType: 'distance', durationValue: 12000 }] }] },
  });
  for (const [plan_id, week_start] of [['p1', '2026-12-13'], ['w1', ''], ['w2', '']]) {
    mem.tables.weekly_plan_versions.push({ id: `v-${plan_id}`, plan_id, state: 'published', week_start, athlete_id: null, published_at: '2026-12-10T00:00:00Z', source: null, body: null });
  }
  mem.tables.athlete_activities.push(
    run('r1', R, '2026-12-01T06:00:00+00:00', 5), run('r2', R, '2026-12-08T06:00:00+00:00', 5),
    run('r3', R, '2026-12-19T23:30:00+00:00', 12), run('r4', R, '2026-12-20T00:30:00+00:00', 18),
    // S runs Sunday, Tuesday, Saturday: three runs in each of two Sunday weeks, in only one Monday week.
    ...['2026-12-06', '2026-12-08', '2026-12-12', '2026-12-13', '2026-12-15', '2026-12-19']
      .map((d, i) => run(`s${i}`, S, `${d}T06:00:00+00:00`, 1)),
    run('t1', T, '2026-12-16T06:00:00+00:00', 7),
  );
}

const admin = {
  email: 'staff@example.com', isSuperUser: true, canApprove: true, isStaff: true, athleteId: R, role: 'admin', roles: ['admin'], isCoreRunner: false, groupId: G,
};
const trainee = { ...admin, email: 'r@example.com', isSuperUser: false, canApprove: false, isStaff: false, role: 'athlete', roles: ['athlete'] };

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => { once.on = false; vi.setSystemTime(NOON); auth.caller = admin; seed(); });

type Handler = (r: Request, ctx?: unknown) => Promise<Response>;
interface Case { path: string; load: () => Promise<{ GET: unknown }>; ctx?: unknown; caller?: Record<string, unknown> }
const p = { params: Promise.resolve({ id: R }) };
const CASES: Record<string, Case> = {
  'volume-history': { path: `/api/athletes/volume-history?athleteId=${R}&weeks=4`, load: () => import('@/app/api/athletes/volume-history/route') },
  'volume-history month': { path: `/api/athletes/volume-history?athleteId=${R}&granularity=month&periods=2`, load: () => import('@/app/api/athletes/volume-history/route') },
  'athletes/[id]/stats': { path: `/api/athletes/${R}/stats?weeks=4`, load: () => import('@/app/api/athletes/[id]/stats/route'), ctx: p },
  'athletes/summary': { path: `/api/athletes/summary?athleteId=${R}`, load: () => import('@/app/api/athletes/summary/route') },
  'coach/volume': { path: '/api/coach/volume?weeks=3', load: () => import('@/app/api/coach/volume/route') },
  'coach/roster': { path: '/api/coach/roster', load: () => import('@/app/api/coach/roster/route') },
  'coach/athlete': { path: `/api/coach/athlete/${R}`, load: () => import('@/app/api/coach/athlete/[id]/route'), ctx: p },
  'records/weekly': { path: '/api/records/weekly', load: () => import('@/app/api/records/weekly/route') },
  'records/weekly last week': { path: '/api/records/weekly?weekOffset=-1', load: () => import('@/app/api/records/weekly/route') },
  'records/weekly month': { path: '/api/records/weekly?period=month', load: () => import('@/app/api/records/weekly/route') },
  'records/champions': { path: '/api/records/champions', load: () => import('@/app/api/records/champions/route') },
  'groups/leaderboard': { path: '/api/groups/leaderboard', load: () => import('@/app/api/groups/leaderboard/route') },
  'groups/standings': { path: '/api/groups/standings', load: () => import('@/app/api/groups/standings/route') },
  'club/summary': { path: '/api/club/summary', load: () => import('@/app/api/club/summary/route') },
  'coach/week-km': { path: '/api/coach/week-km?weeks=2', load: () => import('@/app/api/coach/week-km/route') },
  'coach/compliance-grid': { path: '/api/coach/compliance-grid', load: () => import('@/app/api/coach/compliance-grid/route') },
  'coach/quiet': { path: '/api/coach/quiet?days=3', load: () => import('@/app/api/coach/quiet/route') },
  'athletes/[id]/quality-pace': { path: `/api/athletes/${R}/quality-pace?weeks=4`, load: () => import('@/app/api/athletes/[id]/quality-pace/route'), ctx: p },
  'week-story summary': { path: '/api/week-story?mode=summary&at=2026-12-20', load: () => import('@/app/api/week-story/route') },
  'week-story/card': { path: '/api/week-story/card', load: () => import('@/app/api/week-story/card/route') },
  'week-story/compare': { path: '/api/week-story/compare', load: () => import('@/app/api/week-story/compare/route') },
  'admin/not-run': { path: '/api/admin/not-run', load: () => import('@/app/api/admin/not-run/route') },
  'admin/manager-home': { path: '/api/admin/manager-home', load: () => import('@/app/api/admin/manager-home/route') },
  'academy/stats': { path: '/api/academy/stats', load: () => import('@/app/api/academy/stats/route') },
  'academy/trends': { path: '/api/academy/trends?weeks=3', load: () => import('@/app/api/academy/trends/route') },
  'academy/weekly-report/preview': { path: '/api/academy/weekly-report/preview', load: () => import('@/app/api/academy/weekly-report/preview/route') },
  'academy/hub': { path: '/api/academy/hub?view=trainee', load: () => import('@/app/api/academy/hub/route'), caller: trainee },
};

async function text(name: string, extra = ''): Promise<string> {
  const c = CASES[name];
  if (c.caller) auth.caller = c.caller;
  const { GET } = await c.load();
  const res = await (GET as Handler)(new Request(`http://x${c.path}${extra ? `${c.path.includes('?') ? '&' : '?'}${extra}` : ''}`), c.ctx);
  const body = await res.text();
  expect(res.status, body).toBe(200);
  return body;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const plan = async (name: string, extra = ''): Promise<any> => JSON.parse(await text(name, `${name === 'coach/roster' ? 'weekKind' : 'week'}=plan${extra ? `&${extra}` : ''}`));

// Loading twenty route graphs is slow on a busy machine: once, here, not inside a test's five seconds.
beforeAll(async () => { for (const c of Object.values(CASES)) await c.load(); }, 60_000);

describe('without week=plan the answer is what it was before', () => {
  for (const name of Object.keys(CASES)) {
    it(name, async () => {
      const body = await text(name);
      // Two routes answer one field more since 31.12.2026 (lib/coach/effort-today); the rest is still held to the old bytes.
      expect(body.replace(/"effortToday":(null|\d+),/g, '')).toMatchSnapshot();
      expect(body).not.toContain('weekStartsOn');
      // Any other value is not a choice either (the roster's own `week` is a date).
      if (name !== 'coach/roster') expect(await text(name, 'week=monday')).toBe(body);
    });
  }
});

describe('week=plan counts Sunday to Saturday', () => {
  it('every route says so', async () => {
    for (const name of Object.keys(CASES)) {
      auth.caller = admin;
      expect((await plan(name)).weekStartsOn, name).toBe('sunday');
    }
  });

  it('volume-history: 12 km last week, 18 this week', async () => {
    const { series } = await plan('volume-history');
    expect(series.map((w: { weekStart: string; km: number }) => [w.weekStart, w.km])).toEqual([
      ['2026-11-29', 5], ['2026-12-06', 5], ['2026-12-13', 12], ['2026-12-20', 18]]);
    expect(series[2].target).toBeDefined();   // the week's own plan band still finds its plan
    expect((await plan('volume-history month')).series.at(-1)).toMatchObject({ weekStart: '2026-12', km: 35 });
  });

  it('profile stats: the plan line names the same Sunday', async () => {
    const s = await plan('athletes/[id]/stats');
    expect(s.currentWeekStart).toBe('2026-12-20');
    expect(s.thisWeek.km).toBe(18);
    expect(s.planKmWeek).toEqual({ planWeekStart: '2026-12-20', activityWeekStart: '2026-12-20' });
  });

  it('summary: weeks and streaks', async () => {
    expect(await plan('athletes/summary')).toMatchObject({
      thisWeek: { km: 18, runs: 1 }, lastWeek: { km: 12, runs: 1 }, weekStreak: 4, longestStreak: 4,
      biggestWeek: { weekStart: '2026-12-20', km: 18 }, activeWeeksRatio: { active: 3, total: 3 },
    });
  });

  it('coach volume', async () => {
    const v = await plan('coach/volume');
    expect(v.weeks).toEqual(['2026-12-06', '2026-12-13', '2026-12-20']);
    expect(v.athletes.find((a: { athleteId: string }) => a.athleteId === R)).toMatchObject({ series: [5, 12, 18], thisWeekKm: 18, deltaKm: 6 });
  });

  it('coach roster and runner card', async () => {
    const r = await plan('coach/roster');
    expect(r.meta).toMatchObject({ planWeek: '2026-12-20', activityWeek: '2026-12-20' });
    const row = r.runners.find((x: { id: string }) => x.id === R);
    expect([row.kmWeek, row.planKm]).toEqual([18, 18]);
    expect(r.club).toMatchObject({ km: 18, kmPrevSamePoint: 1 });
    const c = await plan('coach/athlete');
    expect(c.staff.load).toEqual({ weekToDateKm: 18, avgPrev4Km: 5.5, activityWeek: '2026-12-20' });
  });

  it('coach roster: kmWeekPlan and the club total count runs only, a ride is only in planKm', async () => {
    mem.tables.athlete_activities.push(
      { ...run('ride', R, '2026-12-20T05:00:00+00:00', 40), activity_type: 'cycling' },
      { ...run('ride-last', R, '2026-12-13T05:00:00+00:00', 30), activity_type: 'cycling' });
    const r = await plan('coach/roster');
    const row = r.runners.find((x: { id: string }) => x.id === R);
    expect([row.kmWeekPlan, row.kmWeek, row.planKm]).toEqual([18, 18, 58]);
    expect(r.runners.find((x: { id: string }) => x.id === S).kmWeekPlan).toBe(0);
    expect(r.club).toMatchObject({ km: 18, kmPrevSamePoint: 1 });
    const before = JSON.parse(await text('coach/roster'));
    expect(before.runners[0]).not.toHaveProperty('kmWeekPlan');
    expect(before.runners.find((x: { id: string }) => x.id === R).kmWeek).toBe(30);
  });

  it('18 km of running and a 40 km ride: runKm is 18 on the strip and in week-km, the old fields stay', async () => {
    mem.tables.athlete_activities.push(
      { ...run('ride', R, '2026-12-20T05:00:00+00:00', 40), activity_type: 'cycling' },
      { ...run('ride-only', T, '2026-12-20T05:00:00+00:00', 25), activity_type: 'cycling' });
    const rosterRow = (body: { runners: Array<{ id: string }> }, id: string) => body.runners.find((x) => x.id === id) as unknown as
      { kmWeekPlan: number; strip: Array<Record<string, unknown>> };
    const roster = await plan('coach/roster');
    expect(rosterRow(roster, R).strip[0]).toMatchObject({ date: '2026-12-20', km: 58, runKm: 18 });
    expect(rosterRow(roster, R).strip[1]).toMatchObject({ km: null, runKm: null });
    expect(rosterRow(roster, T).strip[0]).toMatchObject({ km: 25, runKm: null });   // rode, did not run
    expect(rosterRow(roster, R).kmWeekPlan).toBe(18);

    const { GET } = await import('@/app/api/coach/week-km/route');
    const weekKm = async (q: string) => (await GET(new Request(`http://x/api/coach/week-km?weeks=2${q}`))).json();
    const asked = await weekKm('&week=plan');
    const weeksOf = (body: { runners: Array<{ id: string; weeks: unknown[] }> }, id: string) => body.runners.find((x) => x.id === id)!.weeks;
    expect(asked.weekStartsOn).toBe('sunday');
    expect(weeksOf(asked, R)).toMatchObject([{ week: '2026-12-13', done: 12, runKm: 12 }, { week: '2026-12-20', done: 58, runKm: 18 }]);
    expect(weeksOf(asked, T)).toMatchObject([{ done: 7, runKm: 7 }, { done: 25, runKm: 0 }]);

    const { GET: grid } = await import('@/app/api/coach/compliance-grid/route');
    const gridText = async (q: string) => (await (grid as Handler)(new Request(`http://x/api/coach/compliance-grid?date=2026-12-20${q}`))).text();
    const gridPlan = JSON.parse(await gridText('&week=plan'));
    const cell = gridPlan.packs.flatMap((x: { runners: unknown[] }) => x.runners)
      .find((x: { id: string }) => x.id === R).cells.find((c: { date: string }) => c.date === '2026-12-20');
    expect([gridPlan.weekStartsOn, cell.kind, cell.doneKm, cell.runKm]).toEqual(['sunday', 'unplanned', 58, 18]);
    expect(await gridText('')).toBe(JSON.stringify(gridPlan, (k, v) => (k === 'runKm' || k === 'weekStartsOn' ? undefined : v)));

    // Not asked: neither field nor echo, and everything else is equal.
    const plain = await weekKm('');
    expect(plain).not.toHaveProperty('weekStartsOn');
    expect(JSON.stringify(plain)).not.toContain('runKm');
    const without = JSON.parse(JSON.stringify(asked), (k, v) => (k === 'runKm' || k === 'weekStartsOn' ? undefined : v));
    expect(plain).toEqual(without);
    expect(await text('coach/roster')).not.toContain('runKm');
  });

  it('coach roster: lastRunDay is the last run, lastRun any activity; the Monday copy never has it', async () => {
    mem.tables.athlete_activities.push({ ...run('ride', T, '2026-12-20T05:00:00+00:00', 40), activity_type: 'cycling' });
    for (let i = mem.tables.athlete_activities.length - 1; i >= 0; i--) if (mem.tables.athlete_activities[i].athlete_id === S) mem.tables.athlete_activities.splice(i, 1);
    mem.tables.athlete_activities.push(
      { ...run('s-ride', S, '2026-12-18T05:00:00+00:00', 30), activity_type: 'cycling' },
      run('s-old', S, '2026-10-01T05:00:00+00:00', 10));   // before the days the roster reads
    const days = async () => Object.fromEntries((await plan('coach/roster')).runners
      .map((x: { id: string; lastRun: string | null; lastRunDay: string | null }) => [x.id, [x.lastRun, x.lastRunDay]]));
    const want = { [R]: ['2026-12-20', '2026-12-20'], [T]: ['2026-12-20', '2026-12-16'], [S]: ['2026-12-18', null] };
    // Both orders, through the shared cache.
    expect(await text('coach/roster')).not.toContain('lastRunDay');
    expect(await days()).toEqual(want);
    cache.store.clear();
    expect(await days()).toEqual(want);
    expect(await text('coach/roster')).not.toContain('lastRunDay');
  });

  it('coach quiet: lastRunDay only with week=plan, the same people, two cached copies', async () => {
    const { GET } = await import('@/app/api/coach/quiet/route');
    const quiet = async (q = '') => (await (GET as Handler)(new Request(`http://x/api/coach/quiet?days=3${q}`))).text();
    mem.tables.athlete_activities.push(
      { ...run('ride', T, '2026-12-20T05:00:00+00:00', 40), activity_type: 'cycling' },         // a ride does not end "quiet"
      { ...run('empty', T, '2026-12-17T05:00:00+00:00', 0), duration: 0 });                     // a run row with no distance
    mem.tables.athletes.push(person('aaaaaaaa-0000-4000-8000-000000000004', 'Runner N'));      // never ran
    for (const order of [['', '&week=plan'], ['&week=plan', '']]) {
      cache.store.clear();
      const got: Record<string, string> = {};
      for (const q of order) got[q] = await quiet(q);
      const asked = JSON.parse(got['&week=plan']);
      expect(asked.weekStartsOn).toBe('sunday');
      expect(asked.quiet.map((x: { name: string; lastRun: string | null; lastRunDay: string | null }) => [x.name, x.lastRun, x.lastRunDay]))
        .toEqual([['Runner N', null, null], ['Runner T', '2026-12-17', '2026-12-16']]);
      expect(got['']).toBe(JSON.stringify(asked, (k, v) => (k === 'lastRunDay' || k === 'weekStartsOn' ? undefined : v)));
    }
  });

  it('coach roster: `week` stays a date, and `week=plan` stays refused', async () => {
    const r = await plan('coach/roster', 'week=2026-12-13');
    expect(r.meta).toMatchObject({ planWeek: '2026-12-13', activityWeek: '2026-12-13' });
    expect(r.runners.find((x: { id: string }) => x.id === R).kmWeek).toBe(12);
    const { GET } = await import('@/app/api/coach/roster/route');
    for (const q of ['week=plan', 'week=nope', 'weekKind=plan&week=nope']) {
      expect((await GET(new Request(`http://x/api/coach/roster?${q}`))).status, q).toBe(400);
    }
  });

  it('weekly board: the day columns start on Sunday', async () => {
    const now = await plan('records/weekly');
    expect(now).toMatchObject({ weekStart: '2026-12-20', weekEnd: '2026-12-26', daysLeft: 6, dayKm: [18, 0, 0, 0, 0, 0, 0], myDayKm: [18, 0, 0, 0, 0, 0, 0] });
    const last = await plan('records/weekly last week');
    expect(last).toMatchObject({ weekStart: '2026-12-13', weekEnd: '2026-12-19', dayKm: [1, 0, 1, 7, 0, 0, 13], myDayKm: [0, 0, 0, 0, 0, 0, 12] });
  });

  it('champions: the streak of full weeks', async () => {
    expect((await plan('records/champions')).streak).toMatchObject({ athleteId: S, weeks: 2 });
    expect(JSON.parse(await text('records/champions')).streak).toBeNull();
  });

  it('leaderboard', async () => {
    const b = await plan('groups/leaderboard');
    expect(b.weekStart).toBe('2026-12-20');
    expect(b.leaderboard.map((e: { id: string; distanceKm: number }) => [e.id, e.distanceKm])).toEqual([[R, 18]]);
    expect(b.leaderboardByStreak.map((e: { id: string; weekStreak: number }) => [e.id, e.weekStreak])).toEqual([[R, 4], [S, 2], [T, 1]]);
    expect(b.groupDayKm[G]).toEqual([18, 0, 0, 0, 0, 0, 0]);
    expect(b.lastWeek).toMatchObject({ weekStart: '2026-12-13', weekEnd: '2026-12-19', totalKm: 22 });
  });

  it('pack standings', async () => {
    const s = await plan('groups/standings');
    expect(s.weekStart).toBe('2026-12-20');
    expect(s.squads[0]).toMatchObject({ volumeKmPerMember: 6, consistencyPct: 33 });
  });

  it('club summary: km on the plan weeks', async () => {
    const s = await plan('club/summary');
    expect([s.planWeek, s.activityWeek]).toEqual(['2026-12-20', '2026-12-20']);
    expect(s.km.weeks).toEqual(['2026-12-13', '2026-12-20']);
    expect(s.km.club).toEqual({ current: 18, previous: 22 });
    expect(s.members.active).toBe(1);
  });

  it('club summary, one run recorded twice (`club_runs_once`): it is taken off its own week, on either kind', async () => {
    // Sunday 13.12: the Monday week that ended that day, but the Sunday week of 13–19.12. Read on the wrong kind it is taken
    // off no week, or off another one.
    mem.tables.athlete_activities.push(
      { ...run('tw1', T, '2026-12-13T07:00:00+00:00', 10), source: 'garmin' },
      { ...run('tw2', T, '2026-12-13T07:00:20+00:00', 10), source: 'strava' });
    expect((await plan('club/summary')).km.club).toEqual({ current: 18, previous: 42 });
    once.on = true;
    expect((await plan('club/summary')).km.club).toEqual({ current: 18, previous: 32 });
    const monday = JSON.parse(await text('club/summary'));
    expect([monday.km.weeks, monday.km.club.previous]).toEqual([['2026-12-07', '2026-12-14'], 18]);   // 5 of R, 3 of S, 10 of T
  });

  it('weekly summary, card and comparison: the closed week is 13–19.12, and it is its own plan week', async () => {
    const { summary } = await plan('week-story summary');
    expect(summary).toMatchObject({
      window: { weekStart: '2026-12-13', weekEnd: '2026-12-19' }, planWeek: '2026-12-13', dayKm: [0, 0, 0, 0, 0, 0, 12],
      numbers: { km: 12, runs: 1, dayKm: [0, 0, 0, 0, 0, 0, 12], planShare: 1, lastWeekKm: 5 }, best: { weekStreak: 3 },
    });
    expect((await plan('week-story/card', 'weekStart=2026-12-13')).card.group).toBeNull();   // three runners: withheld (MIN_GROUP_RUNNERS)
    mem.tables.athletes.push(person('aaaaaaaa-0000-4000-8000-000000000005', 'Runner U'));
    mem.tables.athlete_activities.push(run('u1', 'aaaaaaaa-0000-4000-8000-000000000005', '2026-12-16T06:00:00+00:00', 2));
    const { card } = await plan('week-story/card', 'weekStart=2026-12-13');
    expect(card).toMatchObject({ weekStart: '2026-12-13', weekEnd: '2026-12-19', km: 12, vsPlan: { planWeek: '2026-12-13', share: 1, plannedKm: 12, ranKm: 12 }, group: { runners: 4, myKm: 12, myRank: 1 } });
    expect((await plan('week-story/card')).card).toEqual(card);
    const { compare } = await plan('week-story/compare', 'weekStart=2026-12-13');
    expect(compare.trend.weeks.map((w: { weekStart: string; km: number }) => [w.weekStart, w.km]).slice(-2)).toEqual([['2026-12-06', 5], ['2026-12-13', 12]]);
  });

  it('card and compare take a Sunday only with week=plan, and a Monday only without it', async () => {
    for (const [name, mod] of [['card', await import('@/app/api/week-story/card/route')], ['compare', await import('@/app/api/week-story/compare/route')]] as const) {
      const status = async (q: string) => (await mod.GET(new Request(`http://x/api/week-story/${name}?${q}`))).status;
      expect(await status('weekStart=2026-12-13'), name).toBe(400);
      expect(await status('weekStart=2026-12-14'), name).toBe(200);
      expect(await status('week=plan&weekStart=2026-12-13'), name).toBe(200);
      expect(await status('week=plan&weekStart=2026-12-14'), name).toBe(400);
      expect(await status('week=plan&weekStart=2026-12-27'), name).toBe(400);   // a future week
    }
  });

  it('who has not run: only R ran since Sunday, on the list, the message dry run and the manager home', async () => {
    const list = await plan('admin/not-run');
    const names = list.groups.flatMap((g: { people: Array<{ id: string }> }) => g.people.map((x) => x.id)).sort();
    expect([list.weekStart, names]).toEqual(['2026-12-20', [S, T]]);
    const { POST } = await import('@/app/api/admin/not-run/message/route');
    const send = async (q: string) => (await POST(new Request(`http://x/api/admin/not-run/message${q}`, { method: 'POST', body: JSON.stringify({ text: 'hi' }) }))).json();
    expect(await send('?week=plan')).toMatchObject({ weekStart: '2026-12-20', recipients: 2, weekStartsOn: 'sunday' });
    const old = await send('');
    expect(old).toMatchObject({ weekStart: '2026-12-14', recipients: 0 });
    expect(old).not.toHaveProperty('weekStartsOn');
    const { week } = await plan('admin/manager-home');
    expect(week).toMatchObject({ weekStart: '2026-12-20', totals: { members: 3, ran: 1, notYet: 2 } });
  });

  it('academy numbers, trends and hub', async () => {
    const s = await plan('academy/stats');
    expect([s.weekStart, s.team.weekKm, s.team.totalKm]).toEqual(['2026-12-20', 18, 53]);
    const t = await plan('academy/trends');
    expect(t.weeks.map((w: { weekStart: string; km: number }) => [w.weekStart, w.km])).toEqual([['2026-12-06', 8], ['2026-12-13', 22], ['2026-12-20', 18]]);
    const h = await plan('academy/hub');
    expect(h.me.weeklyKm.slice(-2)).toEqual([{ weekStart: '2026-12-13', km: 12 }, { weekStart: '2026-12-20', km: 18 }]);
  });

  it('academy report: the km week is the plan week, in the rows and in the text; the mail is untouched', async () => {
    const r = await plan('academy/weekly-report/preview');
    expect(r).toMatchObject({ weekStart: '2026-12-13', weekEnd: '2026-12-19', kmWeekStart: '2026-12-13', kmWeekEnd: '2026-12-19' });
    expect(r.rows.find((x: { athleteId: string }) => x.athleteId === R).kmWeek).toBe(12);
    expect(r.html).toContain('שבוע ראשון–שבת');
    const { buildWeeklyReport } = await import('@/lib/academy/weekly-report');
    expect(await buildWeeklyReport('2026-12-13')).toMatchObject({ kmWeekStart: '2026-12-14', kmWeekEnd: '2026-12-20' });
  });
});

describe('the week follows Israel\'s date, not the server\'s', () => {
  it('at 00:45 on Sunday in Israel the new week has begun', async () => {
    vi.setSystemTime(JUST_AFTER_MIDNIGHT);
    expect((await plan('volume-history')).series.at(-1)).toMatchObject({ weekStart: '2026-12-20', km: 18 });
    expect((await plan('athletes/summary'))).toMatchObject({ thisWeek: { km: 18 }, weekStreak: 4 });
    for (const name of ['groups/leaderboard', 'groups/standings', 'records/weekly', 'admin/not-run', 'academy/stats', 'academy/hub']) {
      expect((await plan(name)).weekStart, name).toBe('2026-12-20');
    }
    auth.caller = admin;
    expect((await plan('coach/roster')).meta.activityWeek).toBe('2026-12-20');
    expect((await plan('week-story/card')).card.weekStart).toBe('2026-12-13');
  });
});

/**
 * The week the change goes on, 27.12.2026 to 2.1.2027, holds the end of the year. Runner R: 27.12 at 00:10, 31.12 at 23:50,
 * 1.1 at 00:05, Saturday 2.1 at 23:55, and Sunday 3.1 at 00:05.
 */
describe('the week of the new year', () => {
  const BEFORE = new Date('2027-01-02T21:59:00Z');   // Saturday 2.1, 23:59 in Israel
  const AFTER = new Date('2027-01-02T22:01:00Z');    // Sunday 3.1, 00:01 in Israel, still 2.1 in UTC
  beforeEach(() => {
    mem.tables.athlete_activities.push(
      run('y1', R, '2026-12-27T00:10:00+00:00', 8), run('y2', R, '2026-12-31T23:50:00+00:00', 3), run('y3', R, '2027-01-01T00:05:00+00:00', 4),
      run('y4', R, '2027-01-02T23:55:00+00:00', 5));
  });
  const nextRun = () => mem.tables.athlete_activities.push(run('y5', R, '2027-01-03T00:05:00+00:00', 6));

  it('until Saturday midnight it is one week of 20 km, everywhere', async () => {
    vi.setSystemTime(BEFORE);
    expect((await plan('volume-history')).series.slice(-2)).toMatchObject([{ weekStart: '2026-12-20', km: 18 }, { weekStart: '2026-12-27', km: 20 }]);
    expect((await plan('athletes/summary'))).toMatchObject({ thisWeek: { km: 20, runs: 4 }, lastWeek: { km: 18 }, weekStreak: 5 });
    const s = await plan('athletes/[id]/stats');
    expect([s.currentWeekStart, s.thisWeek.km, s.planKmWeek.planWeekStart]).toEqual(['2026-12-27', 20, '2026-12-27']);
    expect(await plan('records/weekly')).toMatchObject({ weekStart: '2026-12-27', weekEnd: '2027-01-02', daysLeft: 0, dayKm: [8, 0, 0, 0, 3, 4, 5] });
    const b = await plan('groups/leaderboard');
    expect([b.weekStart, b.monthStart, b.leaderboard[0].distanceKm]).toEqual(['2026-12-27', '2027-01-01', 20]);
    expect((await plan('groups/standings')).weekStart).toBe('2026-12-27');
    const r = await plan('coach/roster');
    expect([r.meta.planWeek, r.runners.find((x: { id: string }) => x.id === R).kmWeekPlan]).toEqual(['2026-12-27', 20]);
    expect((await plan('coach/volume')).weeks.at(-1)).toBe('2026-12-27');
    expect((await plan('academy/trends')).weeks.at(-1)).toMatchObject({ weekStart: '2026-12-27', km: 20 });
    expect((await plan('club/summary')).km).toMatchObject({ weeks: ['2026-12-20', '2026-12-27'], club: { current: 20, previous: 18 } });
    expect((await plan('week-story/card')).card).toMatchObject({ weekStart: '2026-12-27', weekEnd: '2027-01-02', km: 20 });   // open from Saturday 19:00
  });

  it('two minutes later the next week has begun, and the closed one keeps its 20 km', async () => {
    nextRun();
    vi.setSystemTime(AFTER);
    expect((await plan('volume-history')).series.slice(-2)).toMatchObject([{ weekStart: '2026-12-27', km: 20 }, { weekStart: '2027-01-03', km: 6 }]);
    expect((await plan('athletes/summary'))).toMatchObject({ thisWeek: { km: 6 }, lastWeek: { km: 20 }, weekStreak: 6 });
    expect(await plan('records/weekly')).toMatchObject({ weekStart: '2027-01-03', dayKm: [6, 0, 0, 0, 0, 0, 0] });
    expect(await plan('records/weekly last week')).toMatchObject({ weekStart: '2026-12-27', weekEnd: '2027-01-02', dayKm: [8, 0, 0, 0, 3, 4, 5] });
    const b = await plan('groups/leaderboard');
    expect([b.weekStart, b.leaderboard[0].distanceKm, b.lastWeek.totalKm]).toEqual(['2027-01-03', 6, 20]);
    expect((await plan('coach/roster')).meta).toMatchObject({ planWeek: '2027-01-03', activityWeek: '2027-01-03' });
    expect((await plan('week-story/card', 'weekStart=2026-12-27')).card).toMatchObject({ km: 20, dayKm: [8, 0, 0, 0, 3, 4, 5] });
    expect((await plan('athletes/[id]/quality-pace')).series.at(-1).period).toBe('2027-01-03');
  });

  it('without week=plan the same minute is still the Monday week of 28.12', async () => {
    nextRun();
    vi.setSystemTime(AFTER);
    expect(JSON.parse(await text('records/weekly'))).toMatchObject({ weekStart: '2026-12-28', weekEnd: '2027-01-03', dayKm: [0, 0, 0, 3, 4, 5, 6] });
    expect(JSON.parse(await text('groups/leaderboard'))).toMatchObject({ weekStart: '2026-12-28' });
    expect(JSON.parse(await text('athletes/summary'))).toMatchObject({ thisWeek: { km: 18 } });
  });
});

/**
 * The plan used to roll to next week at Saturday 20:00 while the km stayed ("60 of 40"). With week=plan
 * the two change together, at midnight in Israel. Instants are UTC: winter is +2, summer +3.
 */
describe('profile stats: the plan and the km are one week', () => {
  const stats = async (iso: string, planned: boolean) => {
    vi.setSystemTime(new Date(iso));
    const s = planned ? await plan('athletes/[id]/stats') : JSON.parse(await text('athletes/[id]/stats'));
    return { km: s.currentWeekStart, plan: s.planKmWeek.planWeekStart, planKm: s.planKm };
  };
  // Two plan weeks around `sunday`, 12 km before it and 40 km from it.
  const plans = (sunday: string) => {
    const template = mem.tables.weekly_plans[0];
    const week = (id: string, week_start_date: string, km: number) => ({
      ...template, id, week_start_date,
      parsed_workouts: { workouts: [{ dayOfWeek: 6, name: 'Long', distanceMinKm: km, distanceMaxKm: km, steps: [{ type: 'active', durationType: 'distance', durationValue: km * 1000 }] }] },
    });
    mem.tables.weekly_plans.splice(0, mem.tables.weekly_plans.length, week('w1', addDaysToDateStr(sunday, -7), 12), week('w2', sunday, 40));
  };

  it.each([
    ['Saturday 19:59', '2026-12-19T17:59:00Z', '2026-12-13', 12],
    ['Saturday 20:30', '2026-12-19T18:30:00Z', '2026-12-13', 12],
    ['Saturday 23:59', '2026-12-19T21:59:00Z', '2026-12-13', 12],
    ['Sunday 00:01', '2026-12-19T22:01:00Z', '2026-12-20', 40],
  ])('week=plan, %s', async (_name, iso, sunday, planKm) => {
    plans('2026-12-20');
    expect(await stats(iso, true)).toEqual({ km: sunday, plan: sunday, planKm });
  });

  it('without week=plan the plan still rolls at Saturday 20:00, as in production', async () => {
    plans('2026-12-20');
    expect(await stats('2026-12-19T17:59:00Z', false)).toEqual({ km: '2026-12-14', plan: '2026-12-13', planKm: 12 });
    for (const iso of ['2026-12-19T18:30:00Z', '2026-12-19T21:59:00Z', '2026-12-19T22:01:00Z']) {
      expect(await stats(iso, false)).toEqual({ km: '2026-12-14', plan: '2026-12-20', planKm: 40 });
    }
  });

  it('the clock goes back on Sunday 25.10.2026: the week changes at midnight, and the 25-hour day stays in it', async () => {
    plans('2026-10-25');
    expect(await stats('2026-10-24T20:59:00Z', true)).toEqual({ km: '2026-10-18', plan: '2026-10-18', planKm: 12 });   // Sat 23:59, +3
    expect(await stats('2026-10-24T21:01:00Z', true)).toEqual({ km: '2026-10-25', plan: '2026-10-25', planKm: 40 });   // Sun 00:01, +3
    expect(await stats('2026-10-24T23:30:00Z', true)).toEqual({ km: '2026-10-25', plan: '2026-10-25', planKm: 40 });   // Sun 01:30 again, +2
    expect(await stats('2026-10-25T21:59:00Z', true)).toEqual({ km: '2026-10-25', plan: '2026-10-25', planKm: 40 });   // Sun 23:59, +2
  });

  it('the clock goes forward on Friday 26.3.2027: the next midnight is an hour earlier in UTC', async () => {
    plans('2027-03-28');
    expect(await stats('2027-03-26T00:01:00Z', true)).toEqual({ km: '2027-03-21', plan: '2027-03-21', planKm: 12 });   // Fri 03:01, +3
    expect(await stats('2027-03-27T20:59:00Z', true)).toEqual({ km: '2027-03-21', plan: '2027-03-21', planKm: 12 });   // Sat 23:59, +3
    expect(await stats('2027-03-27T21:01:00Z', true)).toEqual({ km: '2027-03-28', plan: '2027-03-28', planKm: 40 });   // Sun 00:01, +3
  });
});

describe('the shared cache holds the week choice', () => {
  const kmOf = (b: { leaderboard?: Array<{ id: string; distanceKm: number }>; runners?: Array<{ id: string; kmWeek: number }> }) =>
    b.leaderboard?.find((x) => x.id === R)?.distanceKm ?? b.runners?.find((x) => x.id === R)?.kmWeek;
  for (const name of ['groups/leaderboard', 'coach/roster']) {
    it(`${name}: Monday and Sunday answers never mix, whichever is asked first`, async () => {
      const monday = async () => JSON.parse(await text(name));
      expect(kmOf(await monday())).toBe(30);
      expect(kmOf(await plan(name))).toBe(18);
      expect(kmOf(await monday())).toBe(30);
      expect(cache.store.size).toBe(2);
      cache.store.clear();
      expect(kmOf(await plan(name))).toBe(18);
      const back = await monday();
      expect(kmOf(back)).toBe(30);
      expect(back).not.toHaveProperty('weekStartsOn');
    });
  }
});
