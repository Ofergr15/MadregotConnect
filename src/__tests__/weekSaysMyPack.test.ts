// GET /api/plans/week?lane=mine says which pack the member is in also when `lane` cannot (`myPack`), and never in a way that picks a pace.
// Synthetic people only. Now is Tuesday 2026-12-29.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

let db: ReturnType<typeof createMemoryDb>;
let broken = '';
const h = vi.hoisted(() => ({ caller: {} as Record<string, unknown>, easyFrom: null as string | null }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }) }));
vi.mock('@/lib/watch/easy-hold', async (orig) => ({ ...(await orig<object>()), ownWeekOnlyFrom: async () => h.easyFrom }));

const week = await import('@/app/api/plans/week/route');
const { clearYouthCache } = await import('@/lib/youth/world');
const { NextRequest } = await import('next/server');

const ME = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222';
const WEEK = '2026-12-27';
type Pace = { min: number };
type Body = { hasPlan: boolean; ownPlan?: boolean; lane?: number | null; myPack?: number; sessions: Array<{ steps: Array<{ groupPaces: Array<Pace | null> }> }> };
const run = (pace: number, more: object = {}) => ({
  dayOfWeek: 2, name: 'ריצה', workoutKey: 'day-2-part-1-single',
  steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 1000, targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace, ...more }],
});
const plan = (parsed_workouts: object, athlete_id: string | null = null) => db.tables.weekly_plans.push({
  id: `p${db.tables.weekly_plans.length}`, coach_id: COACH_ID, week_start_date: WEEK, athlete_id, status: 'pushed', created_at: '2026-12-26T10:00:00Z', parsed_workouts,
} as never);
const person = (id: string, o: object = {}) => ({ id, coach_id: COACH_ID, name: 'א', status: 'active', approved: true, is_academy: false, is_youth: false, group_id: 'g2', birth_date: '1990-01-01', is_test_account: false, role: 'runner', ...o });
const me = (o: object = {}) => { db.tables.athletes = [person(ME, o), person(OTHER)] as never; };
const read = async (lane = '&lane=mine'): Promise<Body> => {
  const r = await week.GET(new NextRequest(`http://x/api/plans/week?weekStart=${WEEK}${lane}`));
  expect(r.status).toBe(200);
  return r.json();
};
const slots = (b: Body) => b.sessions[0].steps[0].groupPaces.map((p) => p?.min);
const emptyForPack2 = () => plan({ group1: { workouts: [run(200)] }, group2: { workouts: [] }, group3: { workouts: [run(220)] } });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-29T09:00:00+02:00') });
  for (const k of ['info', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {});
  h.caller = { athleteId: ME, isStaff: false, isSuperUser: false }; h.easyFrom = null; broken = ''; clearYouthCache();
  db = createMemoryDb({ fail: (q) => (q.table === broken ? { code: '57014', message: 'timeout' } : null), schema: {
    athletes: ['id', 'coach_id', 'name', 'approved', 'status', 'is_academy', 'is_youth', 'group_id', 'birth_date', 'is_test_account', 'role'],
    groups: ['id', 'name', 'coach_id', 'pace_profile', 'created_at'],
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
    weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'body', 'source', 'version', 'created_at'],
    athlete_pack_history: ['id', 'athlete_id', 'group_id', 'from_date', 'created_at', 'changed_by'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
    day_sessions: ['id', 'session_date', 'title', 'status', 'published_at', 'steps', 'deleted_at'],
  } });
  ['SUB 2:30', 'SUB 2:35', 'SUB 2:45'].forEach((marathonGoal, i) => db.tables.groups.push({ id: `g${i + 1}`, name: `Group ${i + 1}`, coach_id: COACH_ID, pace_profile: { marathonGoal }, created_at: `2026-01-0${i + 1}` } as never));
  me();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('a member of pack 2', () => {
  it('no plan yet: still "no plan", and their pack is said', async () => {
    const b = await read();
    expect(b).toMatchObject({ hasPlan: false, sessions: [], myPack: 2 });
    expect(b).not.toHaveProperty('lane');
  });
  it('the week has nothing for their pack: `lane` stays null, for the pace in their place is pack 1\'s', async () => {
    emptyForPack2();
    const b = await read();
    expect(b).toMatchObject({ hasPlan: true, ownPlan: false, lane: null, myPack: 2 });
    expect(slots(b)).toEqual([200, 200, 220]);
  });
  it('a week of their own: `lane` stays null, for a pace in their pack\'s place may not be theirs', async () => {
    me({ is_academy: true });
    plan({ workouts: [run(200, { group2Pace: { min: 210, max: 210 } })] }, ME);
    const b = await read();
    expect(b).toMatchObject({ hasPlan: true, ownPlan: true, lane: null, myPack: 2 });
    expect(slots(b)).toEqual([200, 210, 200]);
  });
  it('a usual week: `lane` as before, and nothing is said twice', async () => {
    plan({ group1: { workouts: [run(200)] }, group2: { workouts: [run(210)] }, group3: { workouts: [run(220)] } });
    const b = await read();
    expect(b.lane).toBe(2);
    expect(b).not.toHaveProperty('myPack');
  });
  it('the pack of that week, not of today', async () => {
    me({ group_id: 'g3' });
    db.tables.athlete_pack_history.push(
      { id: 'h1', athlete_id: ME, group_id: 'g1', from_date: '2000-01-01', created_at: '2026-12-29T07:00:00Z' } as never,
      { id: 'h2', athlete_id: ME, group_id: 'g3', from_date: '2026-12-29', created_at: '2026-12-29T07:00:00Z' } as never);
    expect((await read()).myPack).toBe(1);
  });
});

describe('not said', () => {
  const cases: Array<[string, () => void]> = [
    ['a new member with no pack', () => me({ group_id: null })],
    ['an academy trainee with no pack', () => me({ is_academy: true, group_id: null })],
    ['a youth, also one with a pack', () => me({ is_youth: true, birth_date: '2010-01-01' })],
    ['a member on an easy week', () => { h.easyFrom = WEEK; }],
    ['a member whose easy week starts later', () => { h.easyFrom = '2027-01-03'; }],
  ];
  it.each(cases)('%s: no plan, a week of their own, a week with nothing for pack 2', async (_who, set) => {
    set();
    expect(await read()).not.toHaveProperty('myPack');
    emptyForPack2();
    expect(await read()).not.toHaveProperty('myPack');
    plan({ workouts: [run(300)] }, ME);
    expect(await read()).not.toHaveProperty('myPack');
  });
  it('to whoever did not ask for their own week, or asked for somebody else\'s', async () => {
    for (const q of ['', `&lane=${OTHER}`]) expect(await read(q)).not.toHaveProperty('myPack');
    emptyForPack2();
    for (const q of ['', `&lane=${OTHER}`]) expect(await read(q)).not.toHaveProperty('myPack');
  });
  it('when the packs were not read: the answer opens as before, without it', async () => {
    broken = 'athlete_pack_history';
    const b = await read();
    expect(b.hasPlan).toBe(false);
    expect(b).not.toHaveProperty('myPack');
  });
});
