// GET /api/plans/week?lane=<another member>: a member in the academy with no pack has no club week, so a visitor reads "no plan".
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
type Body = { hasPlan: boolean; ownPlan?: boolean; lane?: number | null; sessions: Array<{ name: string; steps: Array<{ groupPaces: Array<{ min: number } | null> }> }> };
const run = (pace: number, more: object = {}) => ({
  dayOfWeek: 2, name: 'ריצה', workoutKey: 'day-2-part-1-single',
  steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 1000, targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace, ...more }],
});
const plan = (parsed_workouts: object, athlete_id: string | null = null) => db.tables.weekly_plans.push({
  id: `p${db.tables.weekly_plans.length}`, coach_id: COACH_ID, week_start_date: WEEK, athlete_id, status: 'pushed', created_at: '2026-12-26T10:00:00Z', parsed_workouts,
} as never);
const person = (id: string, o: object = {}) => ({ id, coach_id: COACH_ID, name: 'א', status: 'active', approved: true, is_academy: false, is_youth: false, group_id: 'g2', birth_date: '1990-01-01', is_test_account: false, role: 'runner', ...o });
const them = (o: object = {}) => { db.tables.athletes = [person(ME), person(OTHER, o)] as never; };
const get = (lane: string) => week.GET(new NextRequest(`http://x/api/plans/week?weekStart=${WEEK}${lane}`));
const read = async (lane = `&lane=${OTHER}`): Promise<Body> => {
  const r = await get(lane);
  expect(r.status).toBe(200);
  return r.json();
};
const club = () => plan({ group1: { workouts: [run(200)] }, group2: { workouts: [run(210)] }, group3: { workouts: [run(220)] } });
const NO_PACK = { is_academy: true, group_id: null };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-29T09:00:00+02:00') });
  for (const k of ['info', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {});
  h.caller = { athleteId: ME, isStaff: false, isSuperUser: false }; h.easyFrom = null; broken = ''; clearYouthCache();
  db = createMemoryDb({ fail: (q) => (broken && q.table === 'athletes' && q.columns === broken ? { code: '57014', message: 'timeout' } : null), schema: {
    athletes: ['id', 'coach_id', 'name', 'approved', 'status', 'is_academy', 'is_youth', 'group_id', 'birth_date', 'is_test_account', 'role'],
    groups: ['id', 'name', 'coach_id', 'pace_profile', 'created_at'],
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
    weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'body', 'source', 'version', 'created_at'],
    athlete_pack_history: ['id', 'athlete_id', 'group_id', 'from_date', 'created_at', 'changed_by'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
    day_sessions: ['id', 'session_date', 'title', 'status', 'published_at', 'steps', 'deleted_at'],
  } });
  ['SUB 2:30', 'SUB 2:35', 'SUB 2:45'].forEach((marathonGoal, i) => db.tables.groups.push({ id: `g${i + 1}`, name: `Group ${i + 1}`, coach_id: COACH_ID, pace_profile: { marathonGoal }, created_at: `2026-01-0${i + 1}` } as never));
  them();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('a member who is not staff opens somebody else', () => {
  it.each(['', '&academy=1'])('in the academy with no pack%s: "no plan", as in a week nobody wrote, and not a word of why', async (q) => {
    const nobodyWrote = await read();
    expect(nobodyWrote.hasPlan).toBe(false);
    them(NO_PACK); club();
    expect(await read(`&lane=${OTHER}${q}`)).toEqual(nobodyWrote);
    plan({ workouts: [run(300)] }, OTHER);
    expect(await read(`&lane=${OTHER}${q}`)).toEqual(nobodyWrote);
  });
  it('in the academy with no pack: a one-day session of the club is not their week', async () => {
    them(NO_PACK);
    db.tables.day_sessions.push({ id: 's1', session_date: '2026-12-30', title: 'Session', status: 'published', published_at: '2026-12-26T10:00:00Z', deleted_at: null, steps: run(200).steps } as never);
    expect(await read()).toMatchObject({ hasPlan: false, sessions: [] });
  });
  it.each([
    ['a club member', {}],
    ['in the academy with a pack', { is_academy: true }],
    ['a club member with no pack', { group_id: null }],
  ])('%s: the club\'s week in pack 2\'s pace, as before', async (_who, o) => {
    them(o); club(); plan({ workouts: [run(300)] }, OTHER);
    const b = await read();
    expect(b).toMatchObject({ hasPlan: true, ownPlan: false, lane: 2 });
    expect(b.sessions[0].steps[0].groupPaces[0]?.min).toBe(210);
  });
  it('who they are was not read: an error, never the club\'s week as theirs', async () => {
    them(NO_PACK); club(); broken = 'is_academy, group_id';
    expect((await get(`&lane=${OTHER}`)).status).toBe(500);
  });
});

describe('as before', () => {
  it('staff read the club\'s week there', async () => {
    them(NO_PACK); club();
    for (const c of [{ isStaff: true, isSuperUser: false }, { isStaff: false, isSuperUser: true }]) {
      h.caller = { athleteId: ME, ...c };
      expect(await read()).toMatchObject({ hasPlan: true, ownPlan: false });
    }
  });
  it('the trainee reads their own week', async () => {
    them(NO_PACK); club(); plan({ workouts: [run(300)] }, OTHER);
    h.caller = { athleteId: OTHER, isStaff: false, isSuperUser: false };
    expect(await read('&lane=mine')).toMatchObject({ hasPlan: true, ownPlan: true });
  });
  it('the program page, which names nobody, shows the club\'s week', async () => {
    them(NO_PACK); club();
    expect(await read('')).toMatchObject({ hasPlan: true, ownPlan: false });
  });
});
