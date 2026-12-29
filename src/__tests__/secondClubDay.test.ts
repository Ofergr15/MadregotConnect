import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import type { ParsedWorkout } from '@/lib/ai/types';
import { COACH_ID } from '@/lib/constants';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { createMemoryDb } from './helpers/memory-db';

/**
 * A day of the CLUB's week with two workouts: whose a run is on the trainee's home, and what a share, the pack's lines and the weekend
 * message say of the day. The first block holds every answer while the start dates are not set, by hashes that this very file
 * made on 707de705c. Synthetic data only.
 */
vi.setConfig({ testTimeout: 60_000 });
const start = vi.hoisted(() => ({ own: null as string | null, shown: null as string | null, club: null as string | null }));
vi.mock('@/lib/plans/second-workout-from', () => ({ get SECOND_WORKOUT_FROM() { return start.own; }, get SECOND_WORKOUT_SHOWN_FROM() { return start.shown; } }));
vi.mock('@/lib/plans/second-workout-club-from', () => ({ get SECOND_WORKOUT_CLUB_FROM() { return start.club; } }));

let ids = 0;
const uid = () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`;
const RUNNER = uid(), GROUP = uid(), CLUB = uid();
const staff = { athleteId: uid(), isStaff: true, isSuperUser: true, email: '', role: 'admin', roles: ['admin'], viewingAsBy: null };
const verified = async () => ({ denied: null, caller: staff });
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: () => verified(), requireStaffCaller: () => verified(), requireCallerForAthlete: () => verified() }));
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<object>()), isFeatureEnabled: async () => false }));
vi.mock('@/lib/academy/me-reads', async (orig) => ({ ...(await orig<object>()), loadTraineeUnread: async () => 0 }));
vi.mock('@/lib/push', () => ({ notifyAthletes: vi.fn(), notifyAthlete: vi.fn(), subscriptionsForAthletes: async () => [] }));
vi.mock('@/lib/academy/trainee-coaches', async (orig) => ({ ...(await orig<object>()), traineeIdsOfCoach: async () => [] }));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const WEEK = '2026-12-27', TUE = '2026-12-29', THU = '2026-12-31', WED = '2026-12-30', AFTERNOON = `${TUE}T15:30:00Z`;
type Of = [partKind: string, km: number, more?: object];
const A: Of = ['morning', 10], B: Of = ['evening', 6];
const week = (tue: Of[], thu: Of[] = [['morning', 8], ['evening', 5]]) => normalizeParsedWorkouts({
  workouts: [[2, tue], [4, thu]].flatMap(([dayOfWeek, list]) => (list as Of[]).map(([partKind, km, more], i) => ({
    dayOfWeek, name: `${km}`, description: '', partKind, partIndex: i + 1, ...more,
    steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: km * 1000, targetType: 'pace', targetPaceMinPerKm: 300, targetPaceMaxPerKm: 330 }],
  }))),
}) as unknown as { workouts: ParsedWorkout[] };
const plan = (id: string, athlete_id: string | null, parsed_workouts: unknown) => db.tables.weekly_plans.push({
  id, coach_id: COACH_ID, athlete_id, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-19T10:00:00Z', parsed_workouts });
const DAYS = [A, B];
/** A run on Tuesday; `i`: matched to that workout of the week. */
const ran = (hour: string, km: number, i?: number, date = TUE) => {
  const id = uid();
  db.tables.athlete_activities.push({ id, athlete_id: RUNNER, start_time: `${date}T${hour}:00Z`, distance: km * 1000, duration: km * 315, moving_duration: km * 315, average_pace: 315,
    activity_type: 'running', source: 'garmin', garmin_activity_id: db.tables.athlete_activities.length + 1 });
  if (i !== undefined) db.tables.activity_plan_matches.push({ id: uid(), activity_id: id, athlete_id: RUNNER, weekly_plan_id: CLUB,
    workout_key: db.tables.weekly_plans[0].parsed_workouts.workouts[i].workoutKey, group_number: 1, match_method: 'auto', score: 90 });
};
/* eslint-disable @typescript-eslint/no-explicit-any */
const get = async (path: string, mod: Promise<{ GET: (r: Request) => Promise<Response> }>): Promise<any> => {
  const res = await (await mod).GET(new Request(`http://x/api/academy/${path}`, { headers: { authorization: 'Bearer x' } }));
  expect(res.status).toBe(200);
  return res.json();
};
const home = () => get(`today?athleteId=${RUNNER}`, import('@/app/api/academy/today/route'));
const names = async () => {
  const share = { id: 's1', from_athlete: RUNNER, plan_week_start: WEEK, plan_day: 2, activity_id: null };
  const { moments } = await (await import('@/lib/academy/week-moments-server')).coachWeek(db.client as never, 'coach', WEEK, '2026-12-26T10:00:00Z');
  const stored = db.tables.weekly_plans[0].parsed_workouts.workouts;
  return {
    share: (await (await import('@/lib/workout-shares/server')).loadSummaries(db.client as never, [share as never])).get('s1'),
    pack: (await (await import('@/lib/packs/server')).packSession(db.client as never, TUE, GROUP, { strict: true }))?.title,
    leader: (await import('@/lib/packs/leader-status')).planDays(WEEK, stored)[2].title,
    moments: moments.map((m) => [m.kind, m.body, m.goals]),
  };
};
const everything = async () => ({
  home: await home(), names: await names(),
  week: await get(`adherence?athleteId=${RUNNER}&weekStart=${WEEK}`, import('@/app/api/academy/adherence/route')),
});

const CASES: Record<string, () => void> = {
  'nothing was run': () => { plan(CLUB, null, week(DAYS)); },
  'the first was run': () => { plan(CLUB, null, week(DAYS)); ran('05:00', 10, 0); },
  'the second was run': () => { plan(CLUB, null, week(DAYS)); ran('15:00', 6, 1); },
  'both were run': () => { plan(CLUB, null, week(DAYS)); ran('05:00', 10, 0); ran('15:00', 6, 1); },
  'a run nobody matched': () => { plan(CLUB, null, week(DAYS)); ran('15:00', 6); },
  'two main parts': () => { plan(CLUB, null, week([['main', 10], ['main', 6]])); ran('05:00', 10, 0); },
  'a practice in parts': () => { plan(CLUB, null, week([['warmup', 2], ['main', 8], ['cooldown', 2]])); ran('05:00', 8, 1); },
  'one workout': () => { plan(CLUB, null, week([['single', 10]], [['single', 8]])); ran('05:00', 10, 0); },
};

beforeAll(async () => { vi.useFakeTimers({ toFake: ['Date'], now: new Date(AFTERNOON) }); await import('@/app/api/academy/adherence/route'); }, 120_000);
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
  vi.setSystemTime(new Date(AFTERNOON));
  ids = 100;
  start.own = start.shown = start.club = null;
  db = createMemoryDb({ schema: SCHEMA });
  Object.assign(db.client, { storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) } });
  db.tables.groups.push(...[[GROUP, 'A', 'SUB 2:30'], [uid(), 'B', 'SUB 2:35'], [uid(), 'C', 'SUB 2:45']].map(([id, name, marathonGoal]) => ({ id, name, coach_id: COACH_ID, pace_profile: { marathonGoal } })));
  db.tables.athletes.push({ id: RUNNER, coach_id: COACH_ID, name: 'R', role: 'runner', group_id: GROUP, status: 'active', approved: true, is_academy: true, garmin_auth: 'x' });
});

describe('no start date: to the letter as before', () => {
  const hashes = async (of: () => Promise<unknown>) => {
    const seen: Record<string, string> = {};
    for (const [name, make] of Object.entries(CASES)) {
      for (const t of ['weekly_plans', 'athlete_activities', 'activity_plan_matches', 'activity_loads']) if (db.tables[t]) db.tables[t].length = 0;
      ids = 200; make();
      seen[name] = createHash('sha256').update(JSON.stringify(await of())).digest('hex').slice(0, 16);
    }
    return seen;
  };
  it.each([['none of the three', null], ['only shown', WEEK]])('%s', async (_n, shown) => {
    start.shown = shown;
    expect(await hashes(everything)).toMatchSnapshot();
  });
  it('only a trainee\'s own week has a date: the home of a club day', async () => {
    start.own = WEEK;
    expect(await hashes(home)).toMatchSnapshot();
  });
});

describe('from the club\'s start date on', () => {
  beforeEach(() => { start.own = start.club = WEEK; });
  const card = async () => { const { card: c } = await home(); return [c, ...(c.sameDay ?? [])].map((w: any) => [w.distanceM / 1000, w.done]); };

  it.each<[string, Array<[number, boolean]>]>([
    ['nothing was run', [[10, false], [6, false]]], ['the first was run', [[10, true], [6, false]]], ['the second was run', [[6, true], [10, false]]],
    ['both were run', [[10, true], [6, true]]], ['a run nobody matched', [[10, false], [6, false]]], ['two main parts', [[10, true]]], ['one workout', [[10, true]]],
  ])('the home: %s', async (name, of) => { CASES[name](); expect(await card()).toEqual(of); });

  it('whose the run is was not read: an error, not "not done"', async () => {
    CASES['the first was run']();
    const from = db.client.from.bind(db.client);
    Object.assign(db.client, { from: (t: string) => { if (t === 'activity_plan_matches') throw new Error('down'); return from(t); } });
    const res = await (await import('@/app/api/academy/today/route')).GET(new Request(`http://x/api/academy/today?athleteId=${RUNNER}`, { headers: { authorization: 'Bearer x' } }));
    expect(res.status).toBe(500);
  });

  it('names: both of a morning and an evening, one of a practice in two main parts or in three', async () => {
    const said = async (name: string) => { db.tables.weekly_plans.length = 0; CASES[name](); const n = await names(); return [n.share?.title, n.pack, n.leader, n.moments.find(([k]) => k === 'prep_tue')![1]]; };
    const both = await said('nothing was run');
    for (const text of both) expect(text).toMatch(/10 \+ 6/);
    for (const name of ['two main parts', 'a practice in parts', 'one workout']) for (const text of await said(name)) expect(text).not.toMatch(/\+/);
  });

  it('the weekend message counts both, in the sessions and in the km, and not an optional one', async () => {
    const goals = async (tue: Of[]) => { db.tables.weekly_plans.length = 0; plan(CLUB, null, week(tue)); return JSON.stringify((await names()).moments.find(([k]) => k === 'plan')); };
    expect(await goals(DAYS)).toMatch(/4 מתוך 4/);
    expect(await goals(DAYS)).toMatch(/29/); // 10 + 6 on Tuesday, 8 + 5 on Thursday
    expect(await goals([A, ['evening', 6, { optional: true }]])).toMatch(/3 מתוך 3/);
    start.club = WED;
    expect(await goals(DAYS)).toMatch(/3 מתוך 3/);
    start.club = null;
    const before = await goals(DAYS);
    expect(before).toMatch(/2 מתוך 2/);
    expect(before).toMatch(/18/);
  });
});
