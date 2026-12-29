// Staff see drafts, and a week written by hand is stored as one: written over a club draft it holds the runner's day alone.
// Once the club's week is published, every screen that reads the row itself must show the club's days too. Synthetic people only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { NOW, WEEK, dateOf, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
const ME = '11111111-1111-4111-8111-111111111111', COACH = '22222222-2222-4222-8222-222222222222';
let caller: { athleteId: string; isStaff: boolean; isSuperUser: boolean };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), requireTraineeAccess: async () => ({ denied: null }) }));
vi.mock('@/lib/day-session/week-merge', async (orig) => ({ ...(await orig<object>()), daySessionWorkouts: async () => [] }));
vi.mock('@/lib/plans/plan-coach', () => ({ planCoachFor: async () => null }));
vi.mock('@/lib/plans/match-athlete-activities', async (orig) => ({ ...(await orig<object>()), groupNumberForAthlete: async () => 1, packNumberForAthlete: async () => 1 }));
vi.mock('@/lib/plans/club-week', async (orig) => ({ ...(await orig<object>()), loadNoClubWeek: async () => () => false, withoutClubWeeksNotTheirs: async (_db: unknown, _id: unknown, rows: unknown) => rows }));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), youthHidesTarget: async () => false, youthAthleteIds: async () => ({ ids: new Set(), failed: false }) }));

const { savePersonalWorkout } = await import('@/lib/plans/personal-week');
const week = await import('@/app/api/plans/week/route');
const weekly = await import('@/app/api/dashboard/weekly/route');
const { planBreakdownFor } = await import('@/lib/week-story/server');
const { fetchWeekTargets } = await import('@/lib/plans/week-target-history');
const { copyLastWeek } = await import('@/lib/plan-builder/server');

const club = () => w.tables.weekly_plans.find((p) => !p.athlete_id)!;
const publish = () => Object.assign(club(), { status: 'pushed' });
const save = () => savePersonalWorkout(w.client as never, ME, dateOf(5), { ...w.workout(0, 'מרוץ'), workoutKey: `personal-${dateOf(5)}` } as never);
type Body = { dailyDistances: Array<{ dayOfWeek: number; max: number }> };
const days = (b: Body | null) => b!.dailyDistances.filter((d) => d.max > 0).map((d) => d.dayOfWeek).sort();
const get = (q: string) => week.GET({ nextUrl: new URL(`http://x/api/plans/week?weekStart=${WEEK}${q}`) } as never);
const READERS: Array<[string, () => Promise<number[]>]> = [
  ['the week screen', async () => days(await (await get('')).json())],
  ['the home', async () => days(await (await weekly.GET(new Request('http://x/api/dashboard/weekly'))).json())],
  ['the week on a profile', async () => days(await planBreakdownFor(w.client as never, ME, WEEK, { isStaff: true }) as never)],
];
const target = async () => (await fetchWeekTargets(w.client as never, COACH_ID, [WEEK], ME)).get(WEEK)?.max;
const clubFails = () => {
  const from = w.client.from.bind(w.client);
  w.client.from = ((t: string) => {
    const q = from(t); const is = q.is.bind(q);
    const down: unknown = new Proxy({}, { get: (_o, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'timeout' } }).then(ok) : () => down) });
    if (t === 'weekly_plans') q.is = ((...a: [string, unknown]) => (a[0] === 'athlete_id' ? down : is(...a))) as never;
    return q;
  }) as never;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); w.runner(ME); w.runner(COACH);
  caller = { athleteId: ME, isStaff: true, isSuperUser: false };
  w.plan(null, [3, 4, 5, 6], 'מועדון', { status: 'draft' });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe.each(READERS)('%s, for staff who run', (_n, read) => {
  it('written over a draft: their day alone; published after: the whole week', async () => {
    await save();
    expect(await read()).toEqual([5]);
    publish();
    expect(await read()).toEqual([3, 4, 5, 6]);
  });
  it('a week stored with the draft in it shows none of the draft', async () => {
    w.plan(ME, [3, 4, 5], 'ישן', { status: 'draft' }, { manual: true, personalDays: [5] });
    expect(await read()).toEqual([5]);
  });
});

it('the coach\'s view of a trainee with no week from their coach: the whole week too', async () => {
  Object.assign(w.tables.athletes[0], { is_academy: true });
  await save(); publish();
  caller = { athleteId: COACH, isStaff: true, isSuperUser: false };
  expect(days(await (await get(`&lane=${ME}&academy=1`)).json())).toEqual([3, 4, 5, 6]);
});
it('the target on the km chart, as staff read it', async () => {
  await save();
  const one = await target();
  publish();
  expect(await target()).toBe(one! * 4);
});
it('whether the club\'s week is published was not read: an error on the screens, no target on the chart', async () => {
  await save(); clubFails();
  expect((await get('')).status).toBe(500);
  expect((await weekly.GET(new Request('http://x/api/dashboard/weekly'))).status).toBe(500);
  await expect(planBreakdownFor(w.client as never, ME, WEEK, { isStaff: true })).rejects.toThrow();
  expect(await target()).toBeUndefined();
});
it('an older week that could not be told leaves the charts, and this week stays', async () => {
  const LAST = '2026-12-13';
  publish();
  w.plan(null, [3], 'מועדון', { week_start_date: LAST, status: 'draft' });
  w.plan(ME, [3], 'מועדון', { week_start_date: LAST, status: 'draft' }, { manual: true });
  const res = await weekly.GET(new Request('http://x/api/dashboard/weekly'));
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(days(body)).toEqual([3, 4, 5, 6]);
  expect(body.weeklyVolumes.map((v: { week: string }) => v.week)).toEqual([WEEK]);
});
it('"copy last week" for a trainee passes over a week by hand: it is not one their coach planned', async () => {
  Object.assign(w.tables.athletes[0], { is_academy: true });
  await save();
  w.tables.weekly_plans.find((p) => p.athlete_id === ME)!.created_at = '2026-12-22T00:00:00Z';
  w.plan(ME, [1, 2], 'אישי');
  const got = await copyLastWeek(w.client as never, '2026-12-27', COACH, ME);
  expect((got?.body as { workouts: Array<{ dayOfWeek: number }> }).workouts.map((x) => x.dayOfWeek).sort()).toEqual([1, 2]);
});
