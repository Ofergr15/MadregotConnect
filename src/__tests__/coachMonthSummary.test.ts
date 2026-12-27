import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import type { GradedRunner } from '@/lib/coach/graded-weeks-server';

/** W1: lib/coach/month-summary (pure, and against the in-memory PostgREST) and GET /api/coach/month-summary. */

const SCHEMA = {
  athletes: ['id', 'coach_id', 'name', 'avatar_url', 'group_id', 'is_academy', 'is_youth', 'created_at', 'status', 'approved', 'role', 'availability', 'availability_set_by', 'availability_since', 'approved_at', 'academy_pause_reason', 'garmin_connected_at', 'strava_connected_at'],
  groups: ['id', 'name', 'coach_id', 'pace_profile'],
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'created_at', 'status'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'moving_duration', 'average_pace', 'average_hr', 'activity_type', 'source'],
  activity_plan_matches: ['athlete_id', 'weekly_plan_id', 'workout_key', 'activity_id'],
};
vi.mock('@/lib/plans/club-week-from', () => ({ CLUB_WEEK_RULE_FROM: '2000-01-02' }));
let broken: string | null = null;
let brokenColumn: string | null = null;
const open = () => createMemoryDb({ schema: SCHEMA, fail: (q) => (q.table === broken || (brokenColumn && q.columns?.includes(brokenColumn)) ? { code: '57014', message: 'down' } : null) });
let mem = open();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));

const { buildMonthSummary, computeMonthSummary, monthParts, monthWindow } = await import('@/lib/coach/month-summary');
const { loadGradedWeeks } = await import('@/lib/coach/graded-weeks-server');
const { clearYouthCache } = await import('@/lib/youth/world');

const TODAY = '2026-12-16';
const NOW = new Date('2026-12-16T10:00:00Z');

type Runs = Array<[date: string, km: number]>;
const runner = (id: string, runs: Runs, over: Partial<GradedRunner> = {}): GradedRunner => ({
  id, name: `Runner ${id}`, avatarUrl: null, squad: 1, pack: 'Pack', groupId: 'g1', availability: 'active', joined: '2026-01-01', weeks: [],
  runs: runs.map(([date, km], i) => ({ id: `${id}-${i}`, date, start: `${date}T06:00:00Z`, distance: km * 1000, duration: km * 300, movingDuration: null, averagePace: 300, averageHr: null, activityType: 'running' })),
  ...over,
});
const build = (runners: GradedRunner[], over: Partial<Parameters<typeof buildMonthSummary>[0]> = {}) =>
  buildMonthSummary({ runners, window: monthWindow('2026-12', TODAY), today: TODAY, pack: true, ...over });
const find = (s: ReturnType<typeof build>, code: string) => s.insights.find((i) => i.code === code);

describe('the days (pure)', () => {
  it('a month still going is held against the same days of the month before', () => {
    expect(monthWindow('2026-12', TODAY)).toEqual({ month: '2026-12', from: '2026-12-01', through: TODAY, complete: false, previous: { month: '2026-11', from: '2026-11-01', through: '2026-11-16' } });
  });
  it('a month that is over is held against the whole month before, a longer one too', () => {
    expect(monthWindow('2026-02', TODAY)).toMatchObject({ through: '2026-02-28', complete: true, previous: { month: '2026-01', through: '2026-01-31' } });
    expect(monthWindow('2026-01', TODAY).previous).toEqual({ month: '2025-12', from: '2025-12-01', through: '2025-12-31' });
    // The 30th of March has no day in February.
    expect(monthWindow('2026-03', '2026-03-30').previous.through).toBe('2026-02-28');
  });
  it('weeks are Sunday to Saturday, cut to the month and to today', () => {
    expect(monthParts(monthWindow('2026-12', TODAY))).toEqual([
      { from: '2026-12-01', to: '2026-12-05' }, { from: '2026-12-06', to: '2026-12-12' }, { from: '2026-12-13', to: TODAY },
    ]);
  });
});

describe('buildMonthSummary (pure)', () => {
  const four = () => ['a', 'b', 'c', 'd'].map((id) => runner(id, [['2026-11-10', 10], ['2026-12-07', 10], ['2026-12-14', 10]]));

  it('adds up, and the weeks add up to the month', () => {
    const s = build(four());
    expect(s).toMatchObject({ runners: 4, hidden: false, totals: { ran: 4, runs: 8, km: 80, plannedKm: null, sessionsPlanned: 0 } });
    expect(s.weeks.map((w) => w.km)).toEqual([0, 40, 40]);
    expect(s.byDay).toEqual([0, 8, 0, 0, 0, 0, 0]);
    expect(s.previous).toEqual({ month: '2026-11', through: '2026-11-16', runners: 4, km: 40, nowKm: 80 });
    expect(find(s, 'km_change')).toEqual({ code: 'km_change', km: 80, previousKm: 40, pct: 100 });
    expect(find(s, 'everybody_ran')).toEqual({ code: 'everybody_ran', runners: 4 });
    expect(find(s, 'top_day')).toEqual({ code: 'top_day', weekday: 1, runs: 8 });
  });

  it('a pack of three has no number and nobody named; three trainees of a coach do', () => {
    const three = four().slice(0, 3);
    expect(build(three)).toEqual({
      month: '2026-12', from: '2026-12-01', through: TODAY, complete: false, runners: 3, youthLeftOut: false,
      hidden: true, totals: null, previous: null, weeks: [], byDay: null, insights: [],
    });
    expect(build(three, { pack: false }).totals).toMatchObject({ runs: 6 });
  });

  it('whoever joined since does not make the month bigger, and under four to compare there is no comparison', () => {
    const joined = runner('e', [['2026-12-07', 100]], { joined: '2026-12-01' });
    expect(build([...four(), joined]).previous).toMatchObject({ runners: 4, km: 40, nowKm: 80 });
    expect(build([...four().slice(0, 3), joined]).previous).toBeNull();
  });

  it('no recorded run in 14 days, by name order; not on a break, not new, not seen by name = a number', () => {
    const list = [
      ...four(),
      runner('z', [['2026-12-02', 5]]), // 14 days back is 12-03
      runner('y', [], {}),
      runner('on-3', [['2026-12-03', 5]]),
      runner('break', [], { availability: 'injured' }),
      runner('new', [], { joined: '2026-12-10' }),
      runner('academy', [], { academy: true }),
    ];
    const i = find(build(list, { nameless: (r) => !!r.academy }), 'no_run') as unknown as { people: Array<{ id: string; lastRun: string | null }>; others: number };
    expect(i.people.map((p) => [p.id, p.lastRun])).toEqual([['y', null], ['z', '2026-12-02']]);
    expect(i.others).toBe(1);
    expect(build(list).totals!.onBreak).toBe(1);
  });

  it('no recorded run is said only of somebody known to be active through all of those days', () => {
    const list = [
      ...['a', 'b', 'c', 'd'].map((id) => runner(id, [['2026-11-20', 10]])),
      runner('never', []),
      runner('back-before', [], { availabilitySince: '2026-11-17' }),
      runner('back-in', [], { availabilitySince: '2026-11-18' }),
      runner('back-after', [], { availabilitySince: '2026-12-10' }),
    ];
    const i = find(build(list, { window: monthWindow('2026-11', TODAY) }), 'no_run') as unknown as { people: Array<{ id: string }> };
    expect(i.people.map((p) => p.id)).toEqual(['back-before', 'never']);
  });

  it('a big rise in km, and somebody who came back', () => {
    const rise = runner('r', [['2026-11-02', 25], ['2026-11-12', 25], ['2026-12-06', 30], ['2026-12-13', 60]]);
    const small = runner('s', [['2026-11-02', 40], ['2026-12-06', 79]]);
    const back = runner('k', [['2026-12-06', 3], ['2026-12-08', 3], ['2026-12-10', 3]]);
    const s = build([rise, small, back, ...four()], { recorded: new Set(['k']) });
    expect(find(s, 'km_rise')).toMatchObject({ people: [{ id: 'r', km: 90, previousKm: 50 }], others: 0 });
    expect(find(s, 'came_back')).toMatchObject({ people: [{ id: 'k', runs: 3 }] });
    // A run after the same day of the month before: they did not come back, they ran then too.
    expect(find(build([runner('k', [['2026-11-28', 9], ['2026-12-06', 3], ['2026-12-08', 3], ['2026-12-10', 3]]), ...four()], { recorded: new Set(['k']) }), 'came_back')).toBeUndefined();
    // Nothing says they recorded before: connected now, not back now.
    expect(find(build([back, ...four()]), 'came_back')).toBeUndefined();
  });

  it('the best week is a whole one that is over', () => {
    const s = buildMonthSummary({ runners: [runner('a', [['2026-11-02', 90], ['2026-11-10', 50], ['2026-11-17', 60]])], window: monthWindow('2026-11', TODAY), today: TODAY, pack: false });
    // November began on a Sunday.
    expect(find(s, 'best_week')).toEqual({ code: 'best_week', from: '2026-11-01', to: '2026-11-07', km: 90 });
    // December has one whole week so far: nothing to be best of.
    expect(find(build(four()), 'best_week')).toBeUndefined();
  });

  it('a ride is no run', () => {
    const r = runner('a', [['2026-12-07', 50]]);
    r.runs[0].activityType = 'cycling';
    expect(build([r], { pack: false }).totals).toMatchObject({ ran: 0, runs: 0, km: 0 });
  });

  it('says nothing about one person against the plan', () => {
    const text = JSON.stringify(build(four()).insights);
    expect(text).not.toMatch(/pct":\d+,"id|adherence|rank/);
  });
});

describe('computeMonthSummary', () => {
  const athlete = (id: string, over: Record<string, unknown> = {}) => ({
    id, coach_id: COACH_ID, name: `Runner ${id}`, avatar_url: null, group_id: 'g1', is_academy: false, is_youth: false,
    created_at: '2026-01-01T00:00:00Z', status: 'active', approved: true, role: 'athlete', availability: 'active', availability_set_by: null, ...over,
  });
  const act = (id: string, athleteId: string, day: string, km: number) => ({
    id, athlete_id: athleteId, start_time: `${day}T06:00:00Z`, distance: km * 1000, duration: km * 300, moving_duration: null,
    average_pace: 300, average_hr: null, activity_type: 'running', source: 'garmin',
  });
  const easy = (dayOfWeek: number) => ({ dayOfWeek, name: `Easy ${dayOfWeek}`, distanceMinKm: 10, distanceMaxKm: 10, steps: [{ type: 'active', durationType: 'distance', durationValue: 10000 }] });
  const compute = (over: object = {}) => computeMonthSummary(mem.client, { side: 'club', month: '2026-12', scope: null, groupId: 'g1', now: NOW, namesAcademy: false, ...over });

  beforeEach(() => {
    broken = null; brokenColumn = null; mem = open(); clearYouthCache();
    mem.tables.groups.push({ id: 'g1', name: 'Group 1', coach_id: COACH_ID, pace_profile: null });
    for (const [i, w] of ['2026-11-29', '2026-12-06', '2026-12-13'].entries()) {
      mem.tables.weekly_plans.push({ id: `p${i}`, coach_id: COACH_ID, athlete_id: null, week_start_date: w, parsed_workouts: { workouts: [easy(0), easy(3)] }, created_at: '2026-11-01T00:00:00Z', status: 'pushed' });
    }
    mem.tables.athletes.push(...['a', 'b', 'c', 'd'].map((id) => athlete(id)));
  });

  it('planned and done by the grid: days that are over, and today once it was run', async () => {
    mem.tables.athlete_activities.push(act('1', 'a', '2026-12-06', 10), act('2', 'a', '2026-12-16', 10));
    const s = await compute();
    // Due: 12-02, 12-06, 12-09, 12-13 for each of four, and today's for whoever ran it. 11-29 is November's.
    expect(s.totals).toMatchObject({ sessionsPlanned: 17, sessionsDone: 2, plannedKm: 170, km: 20 });
    expect(s.weeks.map((w) => w.sessionsPlanned)).toEqual([4, 8, 5]);
    expect(find(s, 'sessions')).toEqual({ code: 'sessions', done: 2, planned: 17 });
  });

  it('a youth is not in it, and can take a pack under four', async () => {
    mem.tables.athletes.push(athlete('young', { is_youth: true }));
    expect(await compute()).toMatchObject({ runners: 4, youthLeftOut: true, hidden: false });
    mem.tables.athletes.splice(0, 1);
    clearYouthCache();
    expect(await compute()).toMatchObject({ runners: 3, hidden: true, totals: null });
  });

  it('reads past a thousand runs', async () => {
    for (let i = 0; i < 1300; i++) mem.tables.athlete_activities.push({ ...act(`x${String(i).padStart(5, '0')}`, 'abcd'[i % 4], '2026-12-07', 1), start_time: `2026-12-07T${String(Math.floor(i / 60) % 24).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:00Z`, distance: 1000 + (i % 7) * 700, duration: 20 });
    const s = await compute();
    expect(mem.tables.athlete_activities.length).toBe(1300);
    expect(s.totals!.runs).toBeGreaterThan(1000);
  });

  it('runs that were not read are an error, not an empty month', async () => {
    broken = 'athlete_activities';
    await expect(compute()).rejects.toBeTruthy();
  });

  it('who is on a break was not read = an error, never an injured runner in the list; the other readers go on as before', async () => {
    Object.assign(mem.tables.athletes[0], { availability: 'injured', availability_since: '2026-12-01T08:00:00Z' });
    expect((await compute()).totals).toMatchObject({ onBreak: 1 });
    brokenColumn = 'availability';
    await expect(compute()).rejects.toMatchObject({ code: '57014' });
    const others = await loadGradedWeeks(mem.client, { weeks: ['2026-12-06'], runsTo: TODAY, scope: null, strict: true });
    expect(others.map((r) => r.availability)).toEqual(['active', 'active', 'active', 'active']);
  });

  it('before the availability columns there is a month, and everybody is active', async () => {
    mem = createMemoryDb({ schema: { ...SCHEMA, athletes: SCHEMA.athletes.filter((c) => !c.startsWith('availability')) } });
    clearYouthCache();
    mem.tables.groups.push({ id: 'g1', name: 'Group 1', coach_id: COACH_ID, pace_profile: null });
    mem.tables.athletes.push(...['a', 'b', 'c', 'd'].map((id) => { const { availability: _a, availability_set_by: _s, ...row } = athlete(id); return row; }));
    expect(await compute()).toMatchObject({ runners: 4, totals: { onBreak: 0 } });
  });

  it('a session of a day on a break is not asked for', async () => {
    const reason = (from: string, until: string | null) => JSON.stringify({ break: 'other', from, until });
    // Due without a break: 12-02, 12-06, 12-09, 12-13.
    Object.assign(mem.tables.athletes[0], { availability: 'injured', availability_since: '2026-12-08T08:00:00Z' }); // 2 left
    Object.assign(mem.tables.athletes[1], { availability: 'paused', availability_since: '2026-12-01T08:00:00Z', academy_pause_reason: reason('2026-12-05', '2026-12-10') }); // over by itself: 2 left
    Object.assign(mem.tables.athletes[2], { availability: 'paused', availability_since: '2026-12-01T08:00:00Z', academy_pause_reason: reason('2026-12-13', null) }); // 3 left
    Object.assign(mem.tables.athletes[3], { availability: 'active', availability_since: '2026-12-10T08:00:00Z' }); // since when they were away is not known: 4
    const s = await compute();
    expect(s.totals).toMatchObject({ sessionsPlanned: 11, plannedKm: 110, onBreak: 2 });
    expect(s.weeks.map((w) => w.sessionsPlanned)).toEqual([4, 5, 2]);
  });

  it('came back: recorded before, and connected nothing since', async () => {
    const id = ['a', 'b', 'c', 'd'];
    for (const a of id) for (const d of ['06', '08', '10']) mem.tables.athlete_activities.push(act(`${a}${d}`, a, `2026-12-${d}`, 5));
    for (const a of ['a', 'b', 'c']) mem.tables.athlete_activities.push(act(`${a}-old`, a, '2026-08-01', 5));
    mem.tables.athlete_activities.push({ ...act('d-ride', 'd', '2026-08-01', 30), activity_type: 'cycling' });
    Object.assign(mem.tables.athletes[0], { garmin_connected_at: '2026-02-01T00:00:00Z', strava_connected_at: null });
    Object.assign(mem.tables.athletes[1], { garmin_connected_at: '2026-12-05T00:00:00Z', strava_connected_at: null });
    Object.assign(mem.tables.athletes[2], { garmin_connected_at: null, strava_connected_at: '2026-11-03T00:00:00Z' });
    Object.assign(mem.tables.athletes[3], { garmin_connected_at: '2026-02-01T00:00:00Z', strava_connected_at: null }); // a ride before, no run
    expect(find(await compute(), 'came_back')).toMatchObject({ people: [{ id: 'a', runs: 3 }], others: 0 });
    brokenColumn = 'garmin_connected_at';
    await expect(compute()).rejects.toBeTruthy();
  });
});

describe('GET /api/coach/month-summary', () => {
  it('gates, flags, validates and picks the side', async () => {
    vi.resetModules();
    const state = { denied: null as Response | null, flag: true, caller: { athleteId: 'c1', isStaff: true, isSuperUser: false, role: 'coach', roles: ['coach'] } };
    const scopeOf = vi.fn(async () => new Set(['t1']));
    const compute = vi.fn(async () => ({ month: '2026-11' }));
    vi.doMock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: state.denied, caller: state.caller }) }));
    vi.doMock('@/lib/features/server', () => ({ isFeatureEnabled: async (k: string) => k === 'native_coach_month' && state.flag }));
    vi.doMock('@/lib/academy/staff-scope', async (orig) => ({ ...(await orig<object>()), staffAthleteScope: scopeOf }));
    vi.doMock('@/lib/coach/month-summary', () => ({ clubPacks: async () => [{ id: 'g1', number: 1 }], computeMonthSummary: compute }));
    const { GET } = await import('@/app/api/coach/month-summary/route');
    const call = (q = '') => GET(new Request(`https://x.test/api/coach/month-summary${q}`));

    state.denied = new Response('no', { status: 403 });
    expect((await call()).status).toBe(403);
    state.denied = null;
    state.flag = false;
    expect((await call()).status).toBe(404);
    state.flag = true;
    for (const bad of ['?month=2026-13', '?month=2999-01', '?pack=a;b']) expect((await call(bad)).status, bad).toBe(400);
    expect((await call('?pack=other')).status).toBe(404);
    // A club coach does not have the academy's side.
    expect((await call('?side=academy')).status).toBe(403);
    expect(compute).not.toHaveBeenCalled();

    const ok = await call('?month=2026-11&pack=g1');
    expect(ok.headers.get('cache-control')).toBe('private, no-store');
    expect(await ok.json()).toEqual({ side: 'club', sides: ['club'], packs: [{ id: 'g1', number: 1 }], pack: 'g1', month: '2026-11' });
    expect(compute).toHaveBeenLastCalledWith(expect.anything(), { side: 'club', month: '2026-11', scope: null, groupId: 'g1', namesAcademy: false });

    // An academy coach: their own trainees and nothing of the club.
    state.caller = { ...state.caller, role: 'academy_coach', roles: ['academy_coach'] };
    expect((await call('?side=club')).status).toBe(403);
    expect((await call('?pack=g1')).status).toBe(400);
    expect((await (await call()).json())).toMatchObject({ side: 'academy', sides: ['academy'], packs: [] });
    expect(scopeOf).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ role: 'academy_coach', athleteId: 'c1', isSuperUser: false }), { orThrow: true });
    expect(compute).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ side: 'academy', scope: new Set(['t1']) }));

    vi.spyOn(console, 'error').mockImplementation(() => {});
    scopeOf.mockRejectedValueOnce(new Error('down'));
    expect((await call()).status).toBe(500);
    compute.mockRejectedValueOnce(new Error('availability was not read'));
    expect((await call()).status).toBe(500);
  });
});
