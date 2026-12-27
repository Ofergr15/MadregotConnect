// The youth list can't be read (and was never read in this process): "not known" is never "an adult". No
// screen shows the club's week, target or paces on it, and nothing of the club's goes to a watch. The same
// screens with the list read answer an adult as before. Real routes and readers, synthetic people only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';
import { failingReads, filtersBy, type ReadCall } from './helpers/failing-reads';

const ADULT = '00000000-0000-4000-8000-0000000000a1';
const YOUTH = '00000000-0000-4000-8000-0000000000a2';
const TRAINEE = '00000000-0000-4000-8000-0000000000a3'; // in the academy, with a pack and a week of their own
const ONLY = '00000000-0000-4000-8000-0000000000a4';    // in the academy, no pack, no week of their own
const WEEK = '2026-12-13';
const state = vi.hoisted(() => ({ me: '', unread: false, whoUnread: false, staff: false }));
const mem = createMemoryDb({
  schema: {
    athletes: ['id', 'name', 'coach_id', 'group_id', 'status', 'approved', 'role', 'extra_roles', 'is_academy', 'is_youth', 'is_test_account', 'garmin_auth'],
    groups: ['id', 'name', 'coach_id', 'pace_profile'],
    athlete_pack_history: ['id', 'athlete_id', 'group_id', 'from_date', 'created_at'],
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
    athlete_activities: ['id', 'athlete_id', 'start_time', 'activity_name', 'activity_type', 'distance', 'duration', 'moving_duration', 'average_pace', 'source'],
    activity_plan_matches: ['athlete_id', 'weekly_plan_id', 'workout_key', 'activity_id'],
    workout_deliveries: ['id', 'athlete_id', 'plan_id', 'workout_date', 'workout_key', 'status', 'error_message', 'workout_data', 'created_at'],
  },
});
const youthList = (t: string, c: ReadCall[]) => t === 'athletes' && filtersBy(c, 'eq', 'is_youth');
/** The reader's own row: in the academy, in a pack. */
const whoRow = (t: string, c: ReadCall[]) => t === 'athletes' && c.some(([m, a]) => m === 'select' && String(a[0]).replace(/\s/g, '') === 'is_academy,group_id');
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => failingReads(mem.client, (t, c) => (state.unread && youthList(t, c)) || (state.whoUnread && whoRow(t, c))) }));
const user = () => ({ athleteId: state.me, isStaff: state.staff, isSuperUser: false });
vi.mock('@/lib/auth-session', async (o) => ({
  ...(await o<typeof import('@/lib/auth-session')>()),
  requireAthlete: async () => ({ ok: true, user: user() }),
  requireSession: async () => ({ ok: true, user: user() }),
}));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({
  ...(await o<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: user() }),
  requireCallerForAthlete: async () => ({ denied: null, caller: user() }),
}));

const { clearYouthCache } = await import('@/lib/youth/world');
const { YouthNotRead } = await import('@/lib/plans/scope-server');
const { loadOwnWeek } = await import('@/lib/watch/own-week');
const { missingForAthletes } = await import('@/lib/watch/missing');
const { chooseOwnPlan } = await import('@/lib/watch/own-plan');

const routes: Record<string, () => Promise<Response>> = {
  'dashboard/weekly': async () => (await import('@/app/api/dashboard/weekly/route')).GET(new Request('http://x/api/dashboard/weekly')),
  'plans/week': async () => {
    const { NextRequest } = await import('next/server');
    return (await import('@/app/api/plans/week/route')).GET(new NextRequest(`http://x/api/plans/week?weekStart=${WEEK}&lane=mine`));
  },
  'me/plan-history': async () => (await import('@/app/api/me/plan-history/route')).GET(new Request('http://x/api/me/plan-history')),
  'attendance-weeks': async () => (await import('@/app/api/athletes/[id]/attendance-weeks/route'))
    .GET(new Request('http://x/api/athletes/a/attendance-weeks?weeks=4'), { params: Promise.resolve({ id: state.me }) }),
};
const highlight = async () => (await (await (await import('@/app/api/feed/highlight/route')).GET(new Request('http://x/api/feed/highlight'))).json()).highlight?.week;

const week = (km: number) => ({ workouts: [{ dayOfWeek: 2, name: 'Run', workoutKey: 'k', distanceMinKm: km, distanceMaxKm: km, steps: [{ order: 1, type: 'run', durationType: 'distance', durationValue: km * 1000, targetType: 'no_target' }] }] });
const plan = (id: string, athlete: string | null, km: number) => ({ id, coach_id: COACH_ID, athlete_id: athlete, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-12T09:00:00Z', parsed_workouts: week(km) });
const person = (id: string, over: object = {}) => ({ id, name: 'Runner', coach_id: COACH_ID, group_id: 'g1', status: 'active', approved: true, is_academy: false, is_youth: false, is_test_account: false, garmin_auth: 'enc', ...over });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T09:00:00Z'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  clearYouthCache();
  state.unread = false;
  state.whoUnread = false;
  state.staff = false;
  for (const t of Object.values(mem.tables)) t.length = 0;
  for (const [id, goal] of [['g1', '2:30'], ['g2', '2:35'], ['g3', '2:45']]) mem.tables.groups.push({ id, name: `SUB ${goal}`, coach_id: COACH_ID, pace_profile: { marathonGoal: `SUB ${goal}` } });
  mem.tables.athletes.push(person(ADULT), person(YOUTH, { is_youth: true }), person(TRAINEE, { is_academy: true }), person(ONLY, { is_academy: true, group_id: null }));
  mem.tables.weekly_plans.push(plan('club', null, 50), plan('mine', TRAINEE, 21));
  for (const id of [ADULT, YOUTH, TRAINEE, ONLY]) mem.tables.athlete_activities.push({ id: `run-${id}`, athlete_id: id, start_time: '2026-12-13T07:00:00+00:00', activity_type: 'running', distance: 8000, duration: 2700 });
  // The club's week went out to the watches, and not to these runners.
  mem.tables.workout_deliveries.push({ id: 'd', athlete_id: 'somebody', plan_id: 'club', workout_date: '2026-12-15', workout_key: 'k', status: 'success', created_at: '2026-12-13T09:00:00Z' });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const hasClub = (name: string, body: Record<string, unknown>) =>
  name === 'me/plan-history' ? (body.weeks as Array<{ planId: string }>).some((w) => w.planId === 'club')
    : name === 'attendance-weeks' ? /"planned":[1-9]/.test(JSON.stringify(body)) : body.hasPlan === true;

describe.each(Object.keys(routes))('GET %s', (name) => {
  it('the list read: an adult has the club\'s week, a youth has none', async () => {
    for (const [id, club] of [[ADULT, true], [YOUTH, false]] as const) {
      state.me = id;
      const res = await routes[name]();
      expect(res.status).toBe(200);
      expect(hasClub(name, await res.json())).toBe(club);
    }
  });

  it('the list not read: an error, for an adult and a youth alike', async () => {
    state.unread = true;
    for (const id of [ADULT, YOUTH]) {
      state.me = id;
      const res = await routes[name]();
      expect(res.status).toBe(500);
      expect(Object.keys(await res.json())).not.toContain('hasPlan');
    }
  });

  it('an academy-only trainee has no club week either way: the same answer', async () => {
    state.me = ONLY;
    const read = await (await routes[name]()).json();
    clearYouthCache();
    state.unread = true;
    const res = await routes[name]();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(read);
  });

  it('a list read ten minutes ago still answers', async () => {
    state.me = ADULT;
    const read = await (await routes[name]()).json();
    state.unread = true;
    vi.setSystemTime(new Date('2026-12-14T09:10:00Z'));
    expect(await (await routes[name]()).json()).toEqual(read);
  });
});

describe.each(['dashboard/weekly', 'plans/week'])('GET %s: the reader\'s own row not read', (name) => {
  it('an error, and not the club\'s week for a trainee who has none', async () => {
    state.me = ONLY;
    expect((await (await routes[name]()).json()).hasPlan).toBe(false);
    state.whoUnread = true;
    const res = await routes[name]();
    expect(res.status).toBe(500);
    expect(Object.keys(await res.json())).not.toContain('hasPlan');
  });
});
it('GET dashboard/weekly: a week of the reader\'s own is still answered', async () => {
  state.me = TRAINEE;
  state.whoUnread = true;
  const res = await routes['dashboard/weekly']();
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ hasPlan: true, weekTotalMax: 21 });
});

describe('GET plans/week of another runner\'s pack', () => {
  const lane = async () => {
    const { NextRequest } = await import('next/server');
    return (await import('@/app/api/plans/week/route')).GET(new NextRequest(`http://x/api/plans/week?weekStart=${WEEK}&lane=${ADULT}`));
  };
  it('staff: the same answer, the list read or not', async () => {
    state.me = TRAINEE;
    state.staff = true;
    const read = await (await lane()).json();
    expect(read.hasPlan).toBe(true);
    clearYouthCache();
    state.unread = true;
    const res = await lane();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(read);
  });
  it('a member: hidden while the list is unread, as before', async () => {
    state.me = TRAINEE;
    state.unread = true;
    expect((await lane()).status).toBe(404);
  });
});

describe('GET feed/highlight', () => {
  it('the card stays, without the club\'s target; a week of their own is still the target', async () => {
    state.me = ADULT;
    expect(await highlight()).toMatchObject({ km: 8, targetMin: 50, targetMax: 50 });
    clearYouthCache();
    state.unread = true;
    for (const id of [ADULT, YOUTH]) {
      state.me = id;
      expect(await highlight()).toMatchObject({ km: 8, targetMin: 0, targetMax: 0 });
    }
    state.me = TRAINEE;
    expect(await highlight()).toMatchObject({ km: 8, targetMin: 21, targetMax: 21 });
  });
});

describe('the watch', () => {
  it('the runner\'s week: "not read" for the club\'s, and an academy week still goes', async () => {
    expect(await loadOwnWeek(ADULT, WEEK)).toMatchObject({ plan: { id: 'club' }, kind: 'club', ownOnly: false, notRead: false });
    clearYouthCache();
    state.unread = true;
    for (const id of [ADULT, YOUTH]) expect(await loadOwnWeek(id, WEEK)).toMatchObject({ plan: null, kind: null, notRead: true });
    expect(await loadOwnWeek(TRAINEE, WEEK)).toMatchObject({ plan: { id: 'mine' }, kind: 'academy', notRead: false });
  });

  it('what is missing: nothing of the club\'s, and the evening reminder stops instead of guessing', async () => {
    const people = [{ id: ADULT, garmin_auth: 'enc', is_academy: false, group_id: 'g1' }, { id: YOUTH, garmin_auth: 'enc', is_academy: false, group_id: 'g1' }];
    const ask = async (orThrow = false) => {
      const m = await missingForAthletes(people, WEEK, '2026-12-14', mem.client as never, { orThrow });
      return people.map((p) => m.get(p.id)!.missing);
    };
    expect(await ask()).toEqual([['2026-12-15'], []]);
    clearYouthCache();
    state.unread = true;
    expect(await ask()).toEqual([[], []]);
    await expect(ask(true)).rejects.toBeInstanceOf(YouthNotRead);
  });

  it('whose week it is, when it is not known whether they are a youth', () => {
    type Given = { id: string; athlete_id: string | null; parsed_workouts: object };
    const club: Given = { id: 'club', athlete_id: null, parsed_workouts: {} };
    const own: Given = { id: 'own', athlete_id: 'a', parsed_workouts: {} };
    const race: Given = { id: 'race', athlete_id: 'a', parsed_workouts: { manual: true } };
    const pick = (r: object, youth: boolean | null, ...given: Given[]) => {
      const o = chooseOwnPlan({ id: 'a', is_academy: false, group_id: 'g', ...r }, youth, { given, unread: [] });
      return [o.plan?.id ?? null, o.ownOnly, o.notRead];
    };
    expect(pick({}, null, club)).toEqual([null, true, true]);
    // A youth's own week, or one left from the academy: not known which.
    expect(pick({}, null, own, club)).toEqual([null, true, true]);
    // A race written by hand carries the club's other days.
    expect(pick({}, null, race, club)).toEqual([null, true, true]);
    expect(pick({ is_academy: true }, null, own, club)).toEqual(['own', true, false]);
    expect(pick({ is_academy: true, group_id: null }, null, club)).toEqual([null, true, false]);
    // Known: as before.
    expect(pick({}, false, own, club)).toEqual(['club', false, false]);
    expect(pick({}, true, own, club)).toEqual(['own', true, false]);
    expect(pick({}, true, club)).toEqual([null, true, false]);
  });
});
