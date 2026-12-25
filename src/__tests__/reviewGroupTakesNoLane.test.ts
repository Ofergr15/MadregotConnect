// The App Review group is a row in `groups` and is not one of the club's packs. With a marathon goal
// on it, it took a lane in the one-day send and every slower pack got another pack's paces.
// In-memory database, synthetic people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedWorkout } from '@/lib/ai/types';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

const DATE = '2099-06-10';
let rows = 0;
const mem = createMemoryDb({
  schema: {
    athletes: ['id', 'name', 'email', 'extra_roles', 'is_super_user', 'garmin_auth', 'group_id', 'status', 'approved', 'role', 'is_academy', 'coach_id', 'is_test_account'],
    groups: ['id', 'name', 'pace_profile', 'coach_id'],
    weekly_plans: ['id', 'athlete_id', 'coach_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
    workout_deliveries: ['id', 'plan_id', 'athlete_id', 'workout_date', 'workout_data', 'garmin_workout_id', 'workout_key', 'status', 'error_message', 'provider', 'device_confirmed_at', 'superseded_at', 'created_at'],
  },
  defaults: { workout_deliveries: () => ({ id: `d${++rows}`, created_at: new Date(1e12 + rows).toISOString() }) },
});
let packsFail = false;
/** Which read of the review group fails: who the test accounts are, or which group they are in. */
let reviewFails: '' | 'accounts' | 'groups' = '';
const from = mem.client.from.bind(mem.client);
const db = {
  ...mem.client, rpc: async () => ({ data: null, error: { code: '42883' } }),
  from: (table: string) => {
    const q = from(packsFail && table === 'groups' ? 'not_readable' : table);
    if (table !== 'athletes' || !reviewFails) return q;
    const cols = reviewFails === 'accounts' ? 'id, is_test_account' : 'id, group_id, status';
    return new Proxy(q, { get: (t, k) => k === 'select' ? (c: string) => (c === cols ? from('not_readable') : t).select(c) : Reflect.get(t, k) });
  },
} as never;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn() }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: async () => {} }));

const sent = new Map<string, ParsedWorkout[]>();
vi.mock('@/lib/garmin/push-week', () => ({
  pushWeekToAthlete: async (a: { athlete: { id: string }; plannedWorkouts: ParsedWorkout[] }) => {
    sent.set(a.athlete.id, a.plannedWorkouts);
    return { athleteId: a.athlete.id, athleteName: '', status: 'success' };
  },
}));
const session = {
  id: 's', date: DATE, title: '6 × 1',
  steps: [{ order: 1, type: 'interval', durationType: 'distance', durationValue: 1000, targetType: 'pace', targetPaceMinPerKm: 200, targetPaceMaxPerKm: 200, group2Pace: { min: 210, max: 210 }, group3Pace: { min: 220, max: 220 } }],
};
vi.mock('@/lib/day-session/server', async (orig) => ({ ...(await orig<object>()), readDaySession: async () => ({ setup: true, session }) }));

const staff = { athleteId: 'coach', name: 'coach', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: true };
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: staff }) }));
const background: Promise<unknown>[] = [];
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (p: Promise<unknown>) => { background.push(p); } }));

const dayRoute = await import('@/app/api/day-session/watch/route');
const { startDaySessionSend } = await import('@/lib/day-session/watch');
const { dayWatchChanges } = await import('@/lib/watch/changes');
const { previewWatchEffect } = await import('@/lib/groups/pack-move');
const { planWatchStatus } = await import('@/lib/plans/watch-status');
const { convertToGarminWorkout } = await import('@/lib/garmin/converter');

const LANE: Record<number, number> = { 200: 1, 210: 2, 220: 3 };
const group = (id: string, goal: string | null) => mem.tables.groups.push({ id, name: id, coach_id: COACH_ID, pace_profile: goal ? { marathonGoal: goal } : {} });
const runner = (id: string, groupId: string | null, test = false) => mem.tables.athletes.push({
  id, name: id, garmin_auth: { t: 1 }, group_id: groupId, status: 'active', approved: true, role: 'runner', coach_id: COACH_ID, is_test_account: test,
});
/** Who gets which lane's pace. */
async function lanes(ids: string[]): Promise<Record<string, number>> {
  const { work } = await startDaySessionSend(session as never, ids, null);
  await work;
  return Object.fromEntries(ids.map((id) => [id, LANE[sent.get(id)![0].steps[0].targetPaceMinPerKm!]]));
}

beforeEach(() => {
  for (const t of Object.values(mem.tables)) t.length = 0;
  sent.clear(); background.length = 0; packsFail = false; reviewFails = '';
  runner('reviewer', 'review', true);
});

describe('the one-day send: the review group takes no lane', () => {
  // Not in goal order, and the review group first: neither the row order nor the name may matter.
  const three = (reviewGoal: string | null) => {
    group('review', reviewGoal); group('slow', 'SUB 2:45'); group('fast', 'SUB 2:30'); group('mid', 'SUB 2:35');
    runner('f', 'fast'); runner('m', 'mid'); runner('s', 'slow'); runner('none', null);
  };

  it.each([['faster than all', '2:00'], ['between two packs', '2:32'], ['equal to a pack', '2:35'], ['none', null]])('three packs, its goal %s: each pack its own paces, and no pack is the middle one as before', async (_n, goal) => {
    three(goal);
    expect(await lanes(['f', 'm', 's', 'none'])).toEqual({ f: 1, m: 2, s: 3, none: 2 });
  });

  it.each([['with a goal', '2:32'], ['without one', null]])('two packs and the review group %s: the packs are 1 and 2', async (_n, goal) => {
    group('review', goal); group('mid', '2:35'); group('fast', '2:30');
    runner('f', 'fast'); runner('m', 'mid');
    expect(await lanes(['f', 'm'])).toEqual({ f: 1, m: 2 });
  });

  it('two packs, one without a goal: it still comes before the review group', async () => {
    group('review', '3:30'); group('new', null); group('fast', '2:30');
    runner('f', 'fast'); runner('n', 'new');
    expect(await lanes(['f', 'n'])).toEqual({ f: 1, n: 2 });
  });

  it('a group with a real runner in it is a pack, whoever else is in it', async () => {
    three('2:00'); runner('real', 'review');
    expect(await lanes(['real', 'f', 'm', 's'])).toEqual({ real: 1, f: 2, m: 3, s: 3 });
  });

  it('what was sent is not called an older version', async () => {
    three('2:00');
    await lanes(['f', 'm', 's']);
    for (const id of ['f', 'm', 's']) {
      mem.tables.workout_deliveries.push({
        id: `x-${id}`, plan_id: null, athlete_id: id, workout_date: DATE, workout_key: `day:${DATE}`, status: 'success', created_at: '2099-06-09T10:00:00Z',
        workout_data: convertToGarminWorkout(sent.get(id)![0], {}, { paceTarget: false }),
      });
    }
    expect((await dayWatchChanges(DATE, db)).staleAthletes).toEqual([]);
  });
});

describe('the club week: a pack move and the send status', () => {
  const WEEK = '2099-06-07';   // a Sunday; DATE is its Wednesday
  const week = (pace: number) => ({ workouts: [{ dayOfWeek: 3, name: 'w', steps: [{ order: 1, type: 'interval', durationType: 'distance', durationValue: 1000, targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace }] }] });
  const people = ['f', 'm', 's'];

  beforeEach(() => {
    group('review', '2:00'); group('slow', 'SUB 2:45'); group('fast', 'SUB 2:30'); group('mid', 'SUB 2:35');
    runner('f', 'fast'); runner('m', 'mid'); runner('s', 'slow');
    mem.tables.weekly_plans.push({ id: 'club', athlete_id: null, coach_id: COACH_ID, week_start_date: WEEK, status: 'pushed', parsed_workouts: { group1: week(200), group2: week(210), group3: week(220) } });
  });

  it('a move from pack 1 to pack 2 is that move', async () => {
    const e = await previewWatchEffect(db, { athleteId: 'f', fromGroupId: 'fast', toGroupId: 'mid', fromDate: DATE });
    expect(e).toMatchObject({ fromKey: 'group1', toKey: 'group2' });
  });

  it('the send status shows each runner in their own pack', async () => {
    for (const id of people) mem.tables.workout_deliveries.push({ id: `p-${id}`, plan_id: 'club', athlete_id: id, workout_date: DATE, status: 'success', created_at: '2099-06-06T10:00:00Z' });
    const { runners } = await planWatchStatus('club', WEEK);
    expect(people.map((id) => runners.find((r) => r.athleteId === id)!.pack)).toEqual([0, 1, 2]);
  });
});

describe('the packs could not be read', () => {
  const post = () => dayRoute.POST(new Request('http://x/api/day-session/watch', { method: 'POST', body: JSON.stringify({ date: DATE, athleteIds: ['f', 's'] }) }));
  beforeEach(() => {
    group('fast', '2:30'); group('mid', '2:35'); group('slow', '2:45');
    runner('f', 'fast'); runner('s', 'slow');
  });

  it('the one-day send stops before anything is queued, and says that nothing was sent', async () => {
    packsFail = true;
    const res = await post();
    await Promise.all(background);
    // 503 and not 500: the app reads a 500 as "nobody knows if it went".
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: 'unavailable', error: expect.stringContaining('לא נשלח') });
    expect(sent.size).toBe(0);
    expect(mem.tables.workout_deliveries).toEqual([]);
  });

  it.each(['accounts', 'groups'] as const)('nor is anything sent when it is not known which group is the review group (%s)', async (which) => {
    group('review', '2:00');
    reviewFails = which;
    const res = await post();
    await Promise.all(background);
    expect(res.status).toBe(503);
    expect(sent.size).toBe(0);
    expect(mem.tables.workout_deliveries).toEqual([]);
  });

  it('read again, the same send goes to each on their own paces', async () => {
    const res = await post();
    await Promise.all(background);
    expect(res.status).toBe(200);
    expect([...sent.keys()].sort()).toEqual(['f', 's']);
    expect(['f', 's'].map((id) => LANE[sent.get(id)![0].steps[0].targetPaceMinPerKm!])).toEqual([1, 3]);
  });

  it('the send record of the day is an error, not everybody in the middle pack', async () => {
    packsFail = true;
    expect((await dayRoute.GET(new Request(`http://x/api/day-session/watch?date=${DATE}`))).status).toBe(500);
    await expect(planWatchStatus('club', '2099-06-07')).rejects.toThrow();
  });

  it('a pack move answers "could not check", not "same paces"', async () => {
    packsFail = true;
    mem.tables.weekly_plans.push({ id: 'club', athlete_id: null, coach_id: COACH_ID, week_start_date: '2099-06-07', status: 'pushed', parsed_workouts: { group1: { workouts: [] }, group2: { workouts: [] }, group3: { workouts: [] } } });
    expect(await previewWatchEffect(db, { athleteId: 'f', fromGroupId: 'fast', toGroupId: 'mid', fromDate: DATE })).toBeNull();
  });
});
