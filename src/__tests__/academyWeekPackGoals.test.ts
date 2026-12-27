// "The whole group week" (copy-week, fromClub) and "update next week" (missed-week) write a week from the
// club's: the pack's version and its paces go by the packs' goals, and a guess writes nothing.
// The real readers on a memory database. Synthetic people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, type QueryLog } from './helpers/memory-db';
import { referenceFromGoal } from '@/lib/academy/senior-pick';

const TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' };
let mem = createMemoryDb({ schema: {} });
let fails: (q: QueryLog) => boolean = () => false;
let today = '2026-10-20';
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<object>()), israelToday: () => today }));
const caller = { athleteId: 'coach', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: true, email: 'c@x' };
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), requireTraineeAccess: async () => ({ denied: null, caller }), visibleTraineeIds: async () => null }));
const told = vi.fn(async () => ({}));
vi.mock('@/lib/academy/loop-notify', () => ({ notifyMissedWeek: () => told(), notifyPlanSaved: () => told() }));
const pushed = vi.fn(async () => ({ status: 'success' }));
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: () => pushed() }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));

const { COACH_ID } = await import('@/lib/constants');
const copyRoute = await import('@/app/api/academy/copy-week/route');
const missedRoute = await import('@/app/api/academy/missed-week/route');

const THIS = '2026-10-18', NEXT = '2026-10-25';
type Day = { dayOfWeek: number; name: string; steps: object[] };
const paced = (dayOfWeek: number, name: string, sec = 300, metres = 5000): Day => ({ dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: metres, targetType: 'pace', targetPaceMinPerKm: sec, targetPaceMaxPerKm: sec + 20 }] });
const free = (dayOfWeek: number, name: string): Day => ({ dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'no_target' }] });
const plan = (id: string, week: string, athlete: string | null, parsed: object) => mem.tables.weekly_plans.push(
  { id, coach_id: COACH_ID, week_start_date: week, athlete_id: athlete, parsed_workouts: parsed, status: 'published', created_at: '2026-10-01T00:00:00Z', original_input: null });
const versions = { group1: { workouts: [paced(4, 'v1', 200, 5000)] }, group2: { workouts: [paced(4, 'v2', 210, 6000)] }, group3: { workouts: [paced(4, 'v3', 220, 7000)] } };
const pack = (id: string, name: string, marathonGoal: string | null) => mem.tables.groups.push({ id, name, coach_id: COACH_ID, pace_profile: marathonGoal ? { marathonGoal } : null });
/** Names and goals that disagree: 'Group 1' is the slowest. */
const packs = () => { pack('a', 'Group 1', 'SUB 3:00'); pack('b', 'Group 2', 'SUB 2:40'); pack('c', 'Group 3', 'SUB 2:50'); };
const unclear = () => { pack('a', 'Group 1', 'SUB 3:00'); pack('b', 'Group 2', 'SUB 2:40'); };

const call = (POST: (r: Request) => Promise<Response>, b: object) => POST(new Request('http://x.test/', { method: 'POST', body: JSON.stringify(b) }));
const copy = (over: object = {}) => call(copyRoute.POST, { fromClub: true, athleteId: 't1', weekStart: NEXT, send: true, ...over });
const missed = (option: string) => call(missedRoute.POST, { athleteId: 't1', weekStart: THIS, option });
const own = () => mem.tables.weekly_plans.find((p) => p.athlete_id === 't1' && p.week_start_date === NEXT)?.parsed_workouts.workouts as Array<Day & { steps: Array<{ durationValue: number; targetPaceMinPerKm?: number }> }> | undefined;

const UNCLEAR = { error: 'pace groups unclear', reason: 'pace-groups-unclear', code: 'pace-groups-unclear' };
const nothing = async (ask: () => Promise<Response>, status: number, answer?: object) => {
  const before = JSON.stringify(mem.tables);
  const res = await ask();
  expect(res.status).toBe(status);
  if (answer) expect(await res.json()).toEqual(answer);
  expect(JSON.stringify(mem.tables)).toBe(before);
  expect(pushed).not.toHaveBeenCalled();
  expect(told).not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  told.mockClear(); pushed.mockClear();
  fails = () => false; today = '2026-10-20';
  mem = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'coach_id', 'email', 'is_academy', 'status', 'academy_band_id', 'garmin_auth', 'group_id', 'is_test_account'],
      groups: ['id', 'name', 'coach_id', 'pace_profile'], academy_bands: ['id', 'band_number', 'pace_profile', 'active'],
      weekly_plans: ['id', 'coach_id', 'week_start_date', 'athlete_id', 'parsed_workouts', 'status', 'created_at', 'original_input'],
      academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'excluded_reason', 'status'],
      academy_coach_decisions: ['athlete_id', 'coach_id', 'kind', 'action', 'basis_test_date', 'week_start', 'changes', 'evidence', 'reason', 'created_at'],
    },
    fail: (q) => (fails(q) ? TIMEOUT : null),
  });
  mem.tables.academy_bands.push({ id: 'b1', band_number: 1, pace_profile: { thresholdPaceSec: 250 }, active: true });
  mem.tables.athletes.push({ id: 't1', name: 'T', coach_id: COACH_ID, email: 't@x', is_academy: true, status: 'active', academy_band_id: 'b1', garmin_auth: { token: 'x' }, group_id: 'a', is_test_account: false });
});

/** The two ways the club's week becomes the trainee's own. */
const WAYS: Array<[string, () => Promise<Response>, number]> = [['copy-week', () => copy(), 7000], ['missed-week, light', () => missed('light'), 5000]];

describe.each(WAYS)('%s: a week written from the club\u2019s', (way, ask, metres) => {
  /** The slowest goal's version: 7 km as written, and 70% of it rounded to half a km (the others give 3.5 and 4). */
  const version3 = () => expect(own()?.map((w) => w.steps[0].durationValue)).toEqual([metres]);

  it('goes by the pack\u2019s goal, not by its name', async () => {
    packs(); plan('club', NEXT, null, versions);
    expect((await ask()).status).toBe(200);
    version3();
    if (way === 'copy-week') expect(own()![0].steps[0].targetPaceMinPerKm).toBe(Math.round((220 * 250) / referenceFromGoal(3 * 3600)));
  });

  it('packs that are not clear: refused with the reason, and nothing is written, sent or told', async () => {
    unclear(); plan('club', NEXT, null, versions);
    await nothing(ask, 400, UNCLEAR);
  });

  it.each([
    ['the packs', (q: QueryLog) => q.table === 'groups'],
    ['who is a test account', (q: QueryLog) => q.table === 'athletes' && !!q.columns?.includes('is_test_account')],
    ['the trainee\u2019s pack', (q: QueryLog) => q.table === 'athletes' && !!q.columns?.includes('groups!group_id')],
    ['the club\u2019s week', (q: QueryLog) => q.table === 'weekly_plans' && q.op === 'select' && q.filters.some((f) => /athlete_id.*null|is.*athlete_id/i.test(f))],
    ['the test the paces come from', (q: QueryLog) => q.table === 'academy_tests'],
    ['the coach\u2019s pace update', (q: QueryLog) => q.table === 'academy_coach_decisions' && q.op === 'select'],
  ])('%s cannot be read: nothing is written, sent or told', async (_what, fail) => {
    packs(); plan('club', NEXT, null, versions);
    let hit = 0;
    fails = (q) => { const f = fail(q); if (f) hit += 1; return f; };
    await nothing(ask, 500);
    expect(hit).toBeGreaterThan(0);
  });

  it('the review group has a goal of its own: it is not a pack', async () => {
    packs(); pack('demo', 'Demo', 'SUB 2:20'); plan('club', NEXT, null, versions);
    mem.tables.athletes.push({ id: 'review', name: 'R', coach_id: COACH_ID, status: 'active', group_id: 'demo', is_test_account: true });
    expect((await ask()).status).toBe(200);
    version3();
  });

  it('two packs and the review group are three goals, and still not clear', async () => {
    unclear(); pack('demo', 'Demo', 'SUB 2:20'); plan('club', NEXT, null, versions);
    mem.tables.athletes.push({ id: 'review', name: 'R', coach_id: COACH_ID, status: 'active', group_id: 'demo', is_test_account: true });
    await nothing(ask, 400, UNCLEAR);
  });

  it('one week for everybody with no paces needs no pack: written also when they are not clear', async () => {
    unclear(); plan('club', NEXT, null, { workouts: [free(4, 'easy')] });
    expect((await ask()).status).toBe(200);
    expect(own()).toHaveLength(1);
  });

  it('one week for everybody with paces was written for pack 1: refused', async () => {
    unclear(); plan('club', NEXT, null, { workouts: [paced(4, 'all')] });
    await nothing(ask, 400, UNCLEAR);
  });
});

describe('what needs no pack goes on when they are not clear', () => {
  beforeEach(() => { unclear(); });

  it('copy-week from one trainee to another', async () => {
    mem.tables.athletes.push({ ...mem.tables.athletes[0], id: 't2', name: 'T2' });
    plan('mine', THIS, 't1', { workouts: [paced(4, 'mine')] });
    const res = await call(copyRoute.POST, { sourceAthleteId: 't1', sourceWeek: THIS, weeks: 1, recipients: ['t2'], mode: 'same', send: false });
    expect(res.status).toBe(200);
    expect(mem.tables.weekly_plans.filter((p) => p.athlete_id === 't2')).toHaveLength(1);
  });

  it('copy-week with no club week says so', async () => {
    await nothing(() => copy(), 409, { error: 'no-club-week' });
  });

  it('missed-week on a week of the trainee\u2019s own', async () => {
    plan('club', NEXT, null, versions); plan('mine', NEXT, 't1', { workouts: [paced(4, 'mine')] });
    expect((await missed('light')).status).toBe(200);
  });

  it('missed-week "repeat" when all of next week is ahead; with days behind, those are the club\u2019s and it is refused', async () => {
    plan('club', NEXT, null, versions); plan('was', THIS, 't1', { workouts: [paced(1, 'was'), paced(5, 'was too')] });
    today = '2026-10-27';
    await nothing(() => missed('repeat'), 400, UNCLEAR);
    today = '2026-10-20';
    expect((await missed('repeat')).status).toBe(200);
    expect(own()?.map((w) => w.dayOfWeek)).toEqual([1, 5]);
  });

  it('missed-week that writes no week', async () => {
    plan('club', NEXT, null, versions);
    expect((await missed('planned')).status).toBe(200);
    expect(own()).toBeUndefined();
  });
});
