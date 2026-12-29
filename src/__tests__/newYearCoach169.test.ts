// Item 169, the coach's side of the week that crosses into 2027: a week timed for an hour of 1.1, and what the staff's board counts.
// Real routes over one in-memory database; synthetic people.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb, uid } from './helpers/memory-db';

const h = vi.hoisted(() => ({ sends: [] as string[] }));
const user = () => ({ athleteId: 'a', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: true, email: 'a@example.test', name: 'a' });
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async (o: { weekStartDate: string; plannedWorkouts: Array<{ name: string }> }) => { h.sends.push(`${o.weekStartDate} ${o.plannedWorkouts.map((w) => w.name).join(',')}`); return { status: 'success' }; } }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => ({}), notifyAthletes: async () => [], localesForAthletes: async () => new Map(), subscriptionsForAthletes: async () => [] }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/workouts/library', () => ({ saveWorkoutsToLibrary: async () => {} }));
vi.mock('@/lib/plans/match-at-publish', () => ({ matchAtPublish: () => {}, PUBLISH_MATCH_LONG_MS: 1 }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller: user() }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: user() }) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const publishRoute = await import('@/app/api/plan-builder/weeks/[week]/publish/route');
const { runScheduledPlanPublishes } = await import('@/lib/plan-builder/server');
const { computeRoster } = await import('@/lib/coach/roster-server');

const SCHEMA = Object.fromEntries(Object.entries((expected as unknown as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
const WEEK = '2026-12-27', NEXT = '2027-01-03', RUNNER = '11111111-1111-4111-8111-111111111111';
const workout = (dayOfWeek: number, name: string) => ({ dayOfWeek, name, workoutKey: `day-${dayOfWeek}-part-1-single`, partIndex: 1, partCount: 1, partKind: 'single', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }] });
const clock = (iso: string) => vi.setSystemTime(new Date(iso));
const tick = () => runScheduledPlanPublishes(db.client as never, new Date());
const isOut = (week: string) => db.tables.weekly_plans.some((p) => p.week_start_date === week && p.status === 'pushed');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T08:00:00+02:00') });
  for (const k of ['info', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {});
  h.sends.length = 0;
  db = createMemoryDb({
    schema: SCHEMA, unique: { weekly_plan_versions: [['week_start', 'version']] },
    defaults: { weekly_plans: () => ({ id: uid(), created_at: new Date().toISOString(), athlete_id: null }), weekly_plan_versions: () => ({ id: uid(), athlete_id: null }) },
  });
  Object.assign(db.client, { rpc: async (fn: string) => (fn.startsWith('cron_lock') ? { data: true, error: null } : { data: null, error: { code: 'PGRST202', message: 'no function' } }) });
  ['SUB 2:30', 'SUB 2:35', 'SUB 2:45'].forEach((marathonGoal, i) => db.tables.groups.push({ id: `g${i + 1}`, name: `Group ${i + 1}`, coach_id: COACH_ID, pace_profile: { marathonGoal }, created_at: `2026-01-0${i + 1}` }));
  db.tables.athletes.push({ id: RUNNER, coach_id: COACH_ID, name: 'r', role: 'runner', status: 'active', approved: true, is_academy: false, is_youth: false, group_id: 'g1', garmin_auth: { t: 1 }, garmin_authed_at: '2026-10-01T08:00:00Z' });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('a week timed for an hour of the new year', () => {
  const time = async (week: string, publishAt: string) => {
    db.tables.weekly_plan_versions.push({ id: uid(), plan_id: null, state: 'draft', week_start: week, athlete_id: null, version: 1, body: { workouts: [workout(5, `of ${week}`)] }, source: null, publish_at: null, publish_opts: null, published_at: null, created_at: '2026-12-29T10:00:00Z' });
    const r = await publishRoute.POST(new Request('http://x/p', { method: 'POST', body: JSON.stringify({ mode: 'scheduled', now: false, publishAt }) }) as never, { params: Promise.resolve({ week }) });
    return { status: r.status, body: await r.json() };
  };

  it.each([
    ['midnight of 1.1', '2026-12-31T22:00:00.000Z', '2026-12-31T23:59:00+02:00', '2027-01-01T00:00:00+02:00'],
    ['Friday 1.1 07:00', '2027-01-01T05:00:00.000Z', '2027-01-01T00:30:00+02:00', '2027-01-01T07:00:00+02:00'],
    ['Saturday 2.1 20:00', '2027-01-02T18:00:00.000Z', '2027-01-02T14:00:00+02:00', '2027-01-02T20:05:00+02:00'],
  ])('%s, asked for on 31.12 at 23:30: not a minute before, and then once', async (_n, publishAt, before, on) => {
    clock('2026-12-31T23:30:00+02:00');
    expect(await time(NEXT, publishAt)).toMatchObject({ status: 200, body: { scheduled: true, publishAt } });
    clock(before); await tick();
    expect([isOut(NEXT), h.sends]).toEqual([false, []]);
    clock(on); await tick(); await tick();
    expect([isOut(NEXT), h.sends]).toEqual([true, [`${NEXT} of ${NEXT}`]]);
  });

  it('an hour of 31.12 asked for on 1.1 at 00:30 has passed, and is not taken for next December', async () => {
    clock('2027-01-01T00:30:00+02:00');
    expect(await time(NEXT, '2026-12-31T18:00:00.000Z')).toMatchObject({ status: 409, body: { code: 'schedule_passed' } });
    await tick();
    expect(isOut(NEXT)).toBe(false);
  });
});

describe('the staff\'s board', () => {
  it.each([
    ['Wed 30.12 08:00', '2026-12-30T08:00:00+02:00', '2026-12-30', WEEK, 10, 10],
    ['Thu 31.12 23:30', '2026-12-31T23:30:00+02:00', '2026-12-31', WEEK, 17, 17],
    ['Fri 1.1 00:30', '2027-01-01T00:30:00+02:00', '2027-01-01', WEEK, 22, 22],
    ['Sat 2.1 14:00', '2027-01-02T14:00:00+02:00', '2027-01-02', WEEK, 42, 42],
    ['Sun 3.1 00:30', '2027-01-03T00:30:00+02:00', '2027-01-03', NEXT, 42, 0],
  ])('%s', async (_n, at, today, planWeek, monday, sunday) => {
    clock(at);
    for (const [start, km] of [['2026-12-29T19:00:00', 10], ['2026-12-31T23:10:00', 7], ['2027-01-01T00:10:00', 5], ['2027-01-02T07:00:00', 20]] as const) {
      if (Date.parse(`${start}+02:00`) < Date.now()) db.tables.athlete_activities.push({ id: uid(), athlete_id: RUNNER, activity_type: 'running', activity_name: 'run', start_time: `${start}+00:00`, distance: km * 1000, duration: km * 330 });
    }
    for (const [startDay, km] of [[1, monday], [0, sunday]] as const) {
      const r = await computeRoster(db.client as never, { week: null, startDay });
      expect([startDay, r.meta.today, r.meta.planWeek, r.runners[0].kmWeek]).toEqual([startDay, today, planWeek, km]);
    }
  });
});
