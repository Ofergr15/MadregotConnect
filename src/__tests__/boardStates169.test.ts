// The weekly board, state by state, through the real routes: a runner with no pack, a week that is only a draft, a write
// that has to be seen at once, and the turn of the year.
// Synthetic people only. Now is Tuesday 2026-12-29, 09:00 in Israel.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb, type QueryLog } from './helpers/memory-db';

let db: ReturnType<typeof createMemoryDb>;
let fails: (q: QueryLog) => boolean = () => false;
const h = vi.hoisted(() => ({ caller: {} as Record<string, unknown>, purged: [] as string[], purgeFails: false }));
vi.mock('next/cache', () => ({ revalidateTag: (t: string) => { if (h.purgeFails) throw new Error('no store'); h.purged.push(t); } }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/group-chat/server', () => ({ syncGroupChats: async () => {} }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }), requireMember: async () => null }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { ...h.caller, email: 'x' } }) }));

// Their coach: the check itself has its own tests.
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), requireTraineeAccess: async () => ({ denied: null, caller: h.caller, pair: null }) }));

const week = await import('@/app/api/plans/week/route');
const weeks = await import('@/app/api/plans/weeks/route');
const weekly = await import('@/app/api/dashboard/weekly/route');
const { afterPackMove } = await import('@/lib/groups/pack-move');
const { savePersonalWorkout } = await import('@/lib/plans/personal-week');
const { packKeyReader } = await import('@/lib/plans/pack-key');
const { clearYouthCache } = await import('@/lib/youth/world');
const { NextRequest } = await import('next/server');

const ME = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222';
const WEEK = '2026-12-27', NEXT = '2027-01-03';
const easy = (day: number, name = 'ריצה קלה') => ({ dayOfWeek: day, name, workoutKey: `day-${day}-part-1-single`, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 10000, targetType: 'pace', targetPaceMinPerKm: 240, targetPaceMaxPerKm: 240, group2Pace: { min: 260, max: 260 }, group3Pace: { min: 300, max: 300 } }] });
const plan = (id: string, week_start_date: string, status: string, o: object = {}) => db.tables.weekly_plans.push({ id, coach_id: COACH_ID, week_start_date, athlete_id: null, status, created_at: '2026-12-26T10:00:00Z', original_input: '', parsed_workouts: { workouts: [0, 2, 4].map((d) => easy(d)) }, ...o } as never);
const json = async (r: Response) => { expect(r.status).toBe(200); return r.json(); };
const board = async (q = '&lane=mine', w = WEEK) => json(await week.GET(new NextRequest(`http://x/api/plans/week?weekStart=${w}${q}`)));
const home = async () => json(await weekly.GET(new NextRequest('http://x/api/dashboard/weekly')));
const lists = async () => json(await weeks.GET(new NextRequest('http://x/api/plans/weeks')));
const list = async () => (await lists()).weekStarts;
const pace = (b: { sessions: Array<{ steps: Array<{ targetPaceMinPerKm: number }> }> }) => b.sessions[1].steps[0].targetPaceMinPerKm;
const packs = (b: { sessions: Array<{ steps: Array<{ group2Pace?: { min: number }; group3Pace?: { min: number } }> }> }) => { const s = b.sessions[1].steps[0]; return [s.group2Pace?.min, s.group3Pace?.min]; };
const me = (o: object = {}) => { db.tables.athletes = [{ id: ME, coach_id: COACH_ID, name: 'א', status: 'active', approved: true, is_academy: false, is_youth: false, group_id: 'g3', birth_date: '1990-01-01', garmin_auth: null, ...o }] as never; };
const moved = (from: string, to: string, day: string) => db.tables.athlete_pack_history.push(
  { id: 'h1', athlete_id: ME, group_id: from, from_date: '2000-01-01', created_at: `${day}T07:00:00Z` } as never,
  { id: 'h2', athlete_id: ME, group_id: to, from_date: day, created_at: `${day}T07:00:00Z` } as never);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-29T09:00:00+02:00') });
  for (const k of ['info', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {});
  fails = () => false; h.purged = []; h.purgeFails = false; h.caller = { athleteId: ME, isStaff: false, isSuperUser: false }; clearYouthCache();
  db = createMemoryDb({ fail: (q) => (fails(q) ? { code: '57014', message: 'timeout' } : null), schema: {
    athletes: ['id', 'coach_id', 'name', 'approved', 'status', 'is_academy', 'is_youth', 'group_id', 'birth_date', 'garmin_auth', 'is_test_account', 'role'],
    groups: ['id', 'name', 'coach_id', 'pace_profile', 'created_at'],
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
    weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'body', 'source', 'version', 'created_at'],
    athlete_pack_history: ['id', 'athlete_id', 'group_id', 'from_date', 'created_at', 'changed_by'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
    day_sessions: ['id', 'session_date', 'title', 'status', 'published_at', 'steps', 'deleted_at'],
    program_weeks: ['id', 'week_start_date'],
    athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'activity_type'],
  } });
  ['SUB 2:30', 'SUB 2:35', 'SUB 2:45'].forEach((marathonGoal, i) => db.tables.groups.push({ id: `g${i + 1}`, name: `Group ${i + 1}`, coach_id: COACH_ID, pace_profile: { marathonGoal }, created_at: `2026-01-0${i + 1}` } as never));
  me();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('whose paces', () => {
  it.each([['g1', 1, 240], ['g2', 2, 260], ['g3', 3, 300]])('pack %s: its own', async (group_id, lane, sec) => {
    plan('c', WEEK, 'pushed'); me({ group_id });
    const b = await board();
    expect([b.lane, pace(b)]).toEqual([lane, sec]);
  });
  it('no pack: the club week, with every pack\'s pace and none of them called theirs', async () => {
    plan('c', WEEK, 'pushed'); me({ group_id: null });
    const b = await board();
    expect(b).toMatchObject({ hasPlan: true, lane: null, ownPlan: false, trainingDays: 3 });
    expect([pace(b), ...packs(b)]).toEqual([240, 260, 300]);
    expect(b.sessions).toEqual((await board('')).sessions); // as the page that shows every pack
  });
  it('no pack, and one-day sessions in a week with no plan: no pack is called theirs', async () => {
    db.tables.day_sessions.push({ id: 's', session_date: '2026-12-29', title: 'אימון', status: 'published', published_at: '2026-12-28T10:00:00Z', steps: easy(2).steps } as never);
    me({ group_id: null });
    expect(await board()).toMatchObject({ hasPlan: true, hasClubPlan: false, lane: null, trainingDays: 1 });
    me({ group_id: 'g3' });
    expect((await board()).lane).toBe(3);
  });
  it.each(['', '&academy=1'])('another athlete with no pack%s: the answer is as it was, never null (the pack page shows a week only by its number)', async (q) => {
    plan('c', WEEK, 'pushed'); me();
    db.tables.athletes.push({ ...db.tables.athletes[0], id: OTHER, name: 'ב', group_id: null } as never);
    h.caller = { athleteId: ME, isStaff: true, isSuperUser: true };
    const b = await board(`&lane=${OTHER}${q}`);
    expect([b.lane, pace(b)]).toEqual([2, 260]);
  });
  // from_date and written, in order. The board, the pack page (it asks for a member's lane) and home's kilometres go by one pack.
  const rows = (...l: Array<[string | null, string]>) => l.forEach(([group_id, from_date], i) => db.tables.athlete_pack_history.push({ id: `r${i}`, athlete_id: ME, group_id, from_date, created_at: `${from_date}T07:00:0${i}Z` } as never));
  const seen = async (w = WEEK) => {
    const own = await board('&lane=mine', w);
    h.caller = { athleteId: OTHER, isStaff: false, isSuperUser: false };
    const page = await board(`&lane=${ME}`, w);
    h.caller = { athleteId: ME, isStaff: false, isSuperUser: false };
    return [own.lane, pace(own), page.lane, pace(page)];
  };
  const left: [string | null, string][] = [['g2', '2000-01-01'], [null, '2026-11-01']];
  const watch = async () => (await packKeyReader(db.client as never))(db.tables.athletes[0].group_id as string);
  it.each([['g1', 1, 240], ['g3', 3, 300]] as const)('no pack on Sunday, placed on Monday in %s: its paces, on their board, the pack page and the watch', async (g, lane, sec) => {
    plan('c', WEEK, 'pushed'); me({ group_id: g });
    rows([g, '2026-12-28']);
    expect([await seen(), await watch()]).toEqual([[lane, sec, lane, sec], `group${lane}`]);
    db.tables.athlete_pack_history.length = 0; rows(...left, [g, '2026-12-28']); // they had left a pack before
    expect([await seen(), await watch()]).toEqual([[lane, sec, lane, sec], `group${lane}`]);
  });
  // The app's pack page (PackPlanRules): it asks for the first member who is not the viewer, and takes only an answer whose `lane` is the pack's number.
  it.each([['g1', 1, 240], ['g2', 2, 260], ['g3', 3, 300]] as const)('the page of pack %s, by a member who had none on Sunday: the pack\'s plan, to everybody', async (g, number, sec) => {
    plan('c', WEEK, 'pushed'); me({ group_id: g }); rows(...left, [g, '2026-12-28']);
    db.tables.athletes.push({ ...db.tables.athletes[0], id: OTHER, name: 'ב' } as never);
    for (const isStaff of [false, true]) {
      h.caller = { athleteId: OTHER, isStaff, isSuperUser: false };
      const b = await board(`&lane=${ME}`);
      expect([b.hasPlan, b.ownPlan, b.lane, b.sessions.length, pace(b)]).toEqual([true, false, number, 3, sec]);
    }
  });
  it('placed on Monday and moved on Tuesday: the week stays with the first', async () => {
    plan('c', WEEK, 'pushed'); me({ group_id: 'g3' });
    rows(['g1', '2026-12-28'], ['g3', '2026-12-29']);
    expect(await seen()).toEqual([1, 240, 1, 240]);
    db.tables.athlete_pack_history.length = 0; rows(...left, ['g1', '2026-12-28'], ['g3', '2026-12-29']);
    expect(await seen()).toEqual([1, 240, 1, 240]);
  });
  it('a pack when the week began, and out of it since: the week stays with that pack', async () => {
    plan('c', WEEK, 'pushed'); me({ group_id: null }); rows(['g3', '2000-01-01'], [null, '2026-12-28']);
    expect(await seen()).toEqual([3, 300, 3, 300]);
  });
  it('left a pack long ago and never placed since: no pack is called theirs', async () => {
    plan('c', WEEK, 'pushed'); me({ group_id: null }); rows(...left);
    expect((await board()).lane).toBeNull();
  });
  it('home: the kilometres are of the pack they were placed in', async () => {
    plan('c', WEEK, 'pushed', { parsed_workouts: Object.fromEntries([1, 2, 3].map((n) => [`group${n}`, { workouts: [{ ...easy(2), distanceMinKm: n * 10, distanceMaxKm: n * 10, steps: [{ ...easy(2).steps[0], durationValue: n * 10000 }] }] }])) });
    me({ group_id: 'g3' }); rows(...left, ['g3', '2026-12-28']);
    expect((await home()).weekTarget).toEqual({ min: 30, max: 30 });
  });
  it('the moves were not read: an error, for a pack and for none', async () => {
    plan('c', WEEK, 'pushed'); fails = (q) => q.table === 'athlete_pack_history';
    const status = async () => (await week.GET(new NextRequest(`http://x/api/plans/week?weekStart=${WEEK}&lane=mine`))).status;
    expect(await status()).toBe(500);
    me({ group_id: null });
    expect(await status()).toBe(500);
  });
  it('no pack: home has the week as well, and its answer names no pack', async () => {
    plan('c', WEEK, 'pushed'); me({ group_id: null });
    const b = await home();
    expect([b.hasPlan, b.trainingDays, 'lane' in b]).toEqual([true, 3, false]);
  });
  describe('no pack: the kilometres of the week', () => {
    const byPack = () => plan('c', WEEK, 'pushed', { parsed_workouts: Object.fromEntries([1, 2, 3].map((n) => [`group${n}`, { workouts: [{ ...easy(2), distanceMinKm: n * 10, distanceMaxKm: n * 10, steps: [{ ...easy(2).steps[0], durationValue: n * 10000 }] }] }])) });
    const km = (b: { weekTarget: unknown; weekTotalMin: number; weekTotalMax: number }) => [b.weekTarget, b.weekTotalMin, b.weekTotalMax];
    it('no goal, and no total an app would take for one; the workouts are all there', async () => {
      byPack(); me({ group_id: null });
      const b = await home();
      expect(km(b)).toEqual([null, 0, 0]);
      expect([b.hasPlan, b.hasClubPlan, b.sessions.length > 0, 'todayChange' in b]).toEqual([true, true, true, false]);
    });
    it('a pack when the week began and out of it since: that pack\'s goal', async () => {
      byPack(); me({ group_id: null }); rows(['g3', '2000-01-01'], [null, '2026-12-28']);
      expect((await home()).weekTarget).toEqual({ min: 30, max: 30 });
    });
    it('staff with no pack: as it was', async () => {
      byPack(); me({ group_id: null }); h.caller = { athleteId: ME, isStaff: true, isSuperUser: false };
      const b = await home();
      expect(b.weekTarget).toEqual({ min: 20, max: 20 });
      expect(b.weekTotalMax).toBeGreaterThan(0);
    });
    it('a week of their own is theirs, with its goal', async () => {
      db.tables.weekly_plans.push({ id: 'own', coach_id: COACH_ID, week_start_date: WEEK, athlete_id: ME, status: 'pushed', created_at: '2026-12-26T10:00:00Z', original_input: '', parsed_workouts: { workouts: [easy(2)] } } as never);
      me({ group_id: null, is_academy: true });
      const b = await home();
      expect([b.ownPlan, b.weekTarget]).toEqual([true, { min: 10, max: 10 }]);
    });
    // plans/week: the week that is closing from Saturday 20:00, and every other week.
    const all = (b: Record<string, unknown>) => ['weekTarget', 'weekTotalMin', 'weekTotalMax', 'weekRequiredMin', 'weekRequiredMax'].map((k) => b[k]);
    const full = (b: Record<string, unknown>) => { expect('weekTarget' in b).toBe(false); expect(b.weekTotalMax).toBeGreaterThan(0); expect(b.weekRequiredMax).toBeGreaterThan(0); };
    it('the board of any week: the same answer, with all its days and workouts', async () => {
      byPack(); me({ group_id: null });
      const b = await board(), every = await board('');
      expect(all(b)).toEqual([null, 0, 0, 0, 0]);
      expect([b.hasPlan, b.lane, b.trainingDays, b.sessions, b.dailyDistances]).toEqual([true, null, every.trainingDays, every.sessions, every.dailyDistances]);
      full(every); // the page of every pack's week is nobody's goal
    });
    it('Saturday 20:01: the week that is closing and the new one', async () => {
      byPack(); plan('n', NEXT, 'pushed'); me({ group_id: null });
      vi.setSystemTime(new Date('2027-01-02T20:01:00+02:00'));
      expect((await home()).currentWeekStart).toBe(NEXT);
      for (const b of [await home(), await board(), await board('&lane=mine', NEXT)]) expect(all(b).slice(0, 3)).toEqual([null, 0, 0]);
    });
    it('the board, as it was: a pack, one they left in mid-week, staff, and a week of their own', async () => {
      byPack(); me({ group_id: 'g3' });
      expect((await board()).weekTotalMax).toBe(30);
      me({ group_id: null }); rows(['g3', '2000-01-01'], [null, '2026-12-28']);
      expect((await board()).weekTotalMax).toBe(30);
      db.tables.athlete_pack_history.length = 0;
      for (const o of [{ isStaff: true, isSuperUser: false }, { isStaff: false, isSuperUser: true }]) { h.caller = { athleteId: ME, ...o }; full(await board()); }
      h.caller = { athleteId: ME, isStaff: false, isSuperUser: false };
      db.tables.weekly_plans.push({ ...db.tables.weekly_plans[0], id: 'own', athlete_id: ME, parsed_workouts: { workouts: [easy(2)] } } as never);
      me({ group_id: null, is_academy: true });
      const b = await board();
      full(b); expect([b.ownPlan, b.weekTotalMax]).toEqual([true, 10]);
    });
    it('the board of another member with no pack: as it was', async () => {
      byPack(); me();
      db.tables.athletes.push({ ...db.tables.athletes[0], id: OTHER, name: 'ב', group_id: null } as never);
      full(await board(`&lane=${OTHER}`));
    });
    it('the pack was not read: no goal is said, and the week\'s total as before', async () => {
      byPack(); fails = (q) => q.table === 'groups';
      const b = await home();
      expect(b.weekTarget).toBeNull();
      expect(b.weekTotalMax).toBeGreaterThan(0);
    });
  });
  it('a pack changed in the middle of the week: the saved copies are dropped, and this week stays with the pack it began in', async () => {
    plan('c', WEEK, 'pushed'); me({ group_id: 'g1' });
    await afterPackMove(db.client as never, { athleteId: ME, fromGroupId: 'g3', toGroupId: 'g1', fromDate: '2026-12-28', by: 'self', skipWatch: true });
    expect(h.purged).toContain('weekly-plans');
    expect((await board()).lane).toBe(3);
  });
  it('a pack changed since: a week that is over keeps the pack it was run in', async () => {
    plan('c', '2026-12-20', 'pushed'); me({ group_id: 'g1' }); moved('g3', 'g1', '2026-12-28');
    expect((await board('&lane=mine', '2026-12-20')).lane).toBe(3);
  });
});

describe('a workout staff wrote for one runner, in the club\'s week', () => {
  const NOTE = '3:50 (4:00) ((4:10))';
  const race = { ...easy(4, 'מבחן אישי'), workoutKey: 'personal-2026-12-31', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'no_target', notes: NOTE }] };
  it.each([['g1', 1, 240], ['g2', 2, 260], ['g3', 3, 300]])('pack %s: the club\'s other days are their pack\'s, and the workout is as written', async (group_id, lane, sec) => {
    plan('c', WEEK, 'pushed'); me({ group_id });
    await savePersonalWorkout(db.client as never, ME, '2026-12-31', race as never);
    const b = await board();
    expect(b).toMatchObject({ lane, ownPlan: true });
    expect(pace(b)).toBe(sec);
    expect(JSON.stringify(b.sessions)).toContain(NOTE);
  });
  it('no pack: every pack\'s pace, and none called theirs', async () => {
    plan('c', WEEK, 'pushed'); me({ group_id: null });
    await savePersonalWorkout(db.client as never, ME, '2026-12-31', race as never);
    const b = await board();
    expect([b.lane, pace(b), ...packs(b)]).toEqual([null, 240, 260, 300]);
  });
  it('one written before (the row does not say so): the answer is as it was', async () => {
    plan('c', WEEK, 'pushed');
    db.tables.weekly_plans.push({ ...db.tables.weekly_plans[0], id: 'old', athlete_id: ME, status: 'draft', parsed_workouts: { workouts: [race], manual: true, personalDays: [4] } } as never);
    const b = await board();
    expect([b.lane, b.ownPlan, pace(b)]).toEqual([3, false, 300]);
    expect(JSON.stringify([b.sessions, await home()])).not.toContain('מבחן אישי');
  });
  it('home has it too, and nobody else reads it: another member and the pack page have the club\'s week', async () => {
    plan('c', WEEK, 'pushed');
    await savePersonalWorkout(db.client as never, ME, '2026-12-31', race as never);
    expect(JSON.stringify(await home())).toContain('מבחן אישי');
    db.tables.athletes.push({ ...db.tables.athletes[0], id: OTHER } as never);
    h.caller = { ...h.caller, athleteId: OTHER };
    for (const b of [await board(), await home(), await board(`&athlete=${ME}`), await board(`&athleteId=${ME}`), await board('&lane=3')]) expect(JSON.stringify(b)).not.toContain('מבחן אישי');
  });
  it('an academy trainee with no pack: the club\'s days that are stored beside it are not shown', async () => {
    plan('c', WEEK, 'pushed'); me({ is_academy: true, group_id: null });
    await savePersonalWorkout(db.client as never, ME, '2026-12-31', race as never);
    expect(await board()).toMatchObject({ hasPlan: false });
  });
});

describe('a write that has to be seen at once', () => {
  const race = () => savePersonalWorkout(db.client as never, ME, '2026-12-31', { ...easy(4, 'מבחן אישי'), workoutKey: 'personal-2026-12-31' } as never);
  it('a workout for one runner, new and changed: the saved copies of the plans are dropped', async () => {
    plan('c', WEEK, 'pushed');
    await race(); expect(h.purged).toEqual(['weekly-plans']);
    await race(); expect(h.purged).toHaveLength(2);
  });
  it('the copies could not be dropped: it is saved all the same', async () => {
    plan('c', WEEK, 'pushed'); h.purgeFails = true;
    expect((await race()).weekStartDate).toBe(WEEK);
  });
  it('nothing was written: nothing is dropped', async () => {
    fails = (q) => q.table === 'weekly_plans';
    await expect(race()).rejects.toThrow();
    expect(h.purged).toEqual([]);
  });
});

describe('a week that is not out', () => {
  it('a draft: no plan on the board and on home', async () => {
    plan('c', WEEK, 'draft');
    expect((await board()).hasPlan).toBe(false);
    expect((await home()).hasPlan).toBe(false);
  });
  it('a draft is not in the list of weeks a runner picks from; staff have it', async () => {
    plan('c', WEEK, 'pushed'); plan('d', NEXT, 'draft');
    expect(await list()).toEqual([WEEK]);
    h.caller = { athleteId: ME, isStaff: true, isSuperUser: false };
    expect(await lists()).toEqual({ weekStarts: [NEXT, WEEK], publishedWeekStarts: [WEEK] }); // and only the one that is out is "uploaded"
  });
  it('the list has the club\'s weeks and the reader\'s own', async () => {
    plan('c', WEEK, 'pushed'); plan('o', NEXT, 'pushed', { athlete_id: OTHER }); plan('m', '2026-12-20', 'pushed', { athlete_id: ME });
    expect(await list()).toEqual([WEEK, '2026-12-20']);
  });
  it('the list not read is an error, not "no weeks"', async () => {
    fails = (q) => q.table === 'weekly_plans';
    expect((await weeks.GET(new NextRequest('http://x/api/plans/weeks'))).status).toBe(500);
  });
});

describe('the turn of the week and of the year', () => {
  const at = async (t: string) => { vi.setSystemTime(new Date(t)); return (await home()).currentWeekStart; };
  it('home opens the next week at 20:00 on Saturday 2.1.2027, and stays there on Sunday', async () => {
    plan('c', WEEK, 'pushed'); plan('n', NEXT, 'pushed');
    expect(await at('2026-12-31T23:59:00+02:00')).toBe(WEEK);
    expect(await at('2027-01-01T00:00:00+02:00')).toBe(WEEK);
    expect(await at('2027-01-02T19:59:59+02:00')).toBe(WEEK);
    expect(await at('2027-01-02T20:00:00+02:00')).toBe(NEXT);
    expect(await at('2027-01-03T00:00:00+02:00')).toBe(NEXT);
    expect(await at('2027-01-09T19:59:00+02:00')).toBe(NEXT);
  });
});
