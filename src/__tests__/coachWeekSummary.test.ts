import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import type { GradedRunner } from '@/lib/coach/graded-weeks-server';

/** R160: lib/coach/week-summary (pure, and against the in-memory PostgREST) and GET /api/coach/month-summary?week=. Made-up people. */

const SCHEMA = {
  athletes: ['id', 'coach_id', 'name', 'avatar_url', 'group_id', 'is_academy', 'is_youth', 'created_at', 'status', 'approved', 'role', 'availability', 'availability_set_by', 'availability_since', 'approved_at', 'academy_pause_reason', 'garmin_connected_at', 'strava_connected_at'],
  groups: ['id', 'name', 'coach_id', 'pace_profile'],
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'created_at', 'status'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'moving_duration', 'average_pace', 'average_hr', 'activity_type', 'source'],
  activity_plan_matches: ['athlete_id', 'weekly_plan_id', 'workout_key', 'activity_id'],
};
vi.mock('@/lib/plans/club-week-from', () => ({ CLUB_WEEK_RULE_FROM: '2000-01-02' }));
let mem = createMemoryDb({ schema: SCHEMA });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));

const { buildWeekSummary, computeWeekSummary, isWeekStart, weekWindow } = await import('@/lib/coach/week-summary');
const { clearYouthCache } = await import('@/lib/youth/world');

/** A Wednesday; its week began on 12-13. */
const TODAY = '2026-12-16';
const WEEK = '2026-12-13';
const LAST = '2026-12-06';

type Runs = Array<[date: string, km: number]>;
const runner = (id: string, runs: Runs, over: Partial<GradedRunner> = {}): GradedRunner => ({
  id, name: `Runner ${id}`, avatarUrl: null, squad: 1, pack: 'Pack', groupId: 'g1', availability: 'active', joined: '2026-01-01', weeks: [],
  runs: runs.map(([date, km], i) => ({ id: `${id}-${i}`, date, start: `${date}T06:00:00Z`, distance: km * 1000, duration: km * 300, movingDuration: null, averagePace: 300, averageHr: null, activityType: 'running' })),
  ...over,
});
const build = (runners: GradedRunner[], over: Partial<Parameters<typeof buildWeekSummary>[0]> = {}) => buildWeekSummary({ runners, week: WEEK, today: TODAY, pack: true, ...over });
type Found = { people: Array<{ id: string; km?: number; runs?: number }>; others: number; days?: number };
const find = (s: ReturnType<typeof build>, code: string) => s.insights.find((i) => i.code === code) as unknown as Found | undefined;
const ids = (s: ReturnType<typeof build>, code: string) => find(s, code)?.people.map((p) => p.id);

describe('the days (pure)', () => {
  it('Sunday to Saturday, up to today, against the week before up to yesterday', () => {
    expect(weekWindow(WEEK, TODAY)).toEqual({ month: WEEK, from: WEEK, through: TODAY, complete: false, compareTo: '2026-12-15', previous: { month: LAST, from: LAST, through: '2026-12-08' } });
    expect(weekWindow(LAST, TODAY)).toMatchObject({ through: '2026-12-12', complete: true, compareTo: '2026-12-12', previous: { from: '2026-11-29', through: '2026-12-05' } });
    // On its Saturday the week is still going; and over the end of a year.
    expect(weekWindow(LAST, '2026-12-12').complete).toBe(false);
    expect(weekWindow('2026-12-27', '2027-01-05').through).toBe('2027-01-02');
  });
  it('only a Sunday starts a week', () => {
    expect([WEEK, LAST, '2026-12-14', '2026-02-29', '2026-13-01', '', 'x'].map(isWeekStart)).toEqual([true, true, false, false, false, false, false]);
  });
});

describe('buildWeekSummary (pure)', () => {
  const four = () => ['a', 'b', 'c', 'd'].map((id) => runner(id, [['2026-12-07', 10], ['2026-12-14', 12]]));

  it('counts only the week, and has the month\'s shape with a week in it', () => {
    const s = build(four());
    expect(s).toMatchObject({ week: WEEK, from: WEEK, through: TODAY, runners: 4, hidden: false, totals: { ran: 4, runs: 4, km: 48 } });
    expect(s).not.toHaveProperty('month');
    expect(s.weeks).toEqual([{ from: WEEK, to: TODAY, km: 48, runs: 4, ran: 4, sessionsPlanned: 0, sessionsDone: 0 }]);
    expect(s.byDay).toEqual([0, 4, 0, 0, 0, 0, 0]);
    expect(s.previous).toEqual({ week: LAST, through: '2026-12-08', runners: 4, km: 40, nowKm: 48 });
    expect(find(s, 'km_change')).toMatchObject({ km: 48, previousKm: 40, pct: 20 });
  });

  it('on the first two days the group is not held against the week before', () => {
    const s = build(four(), { today: '2026-12-14' });
    expect(find(s, 'km_change')).toBeUndefined();
    expect(build(four(), { today: WEEK }).previous).toBeNull(); // no day of it is over
  });

  it('today is in the totals and on neither side of the comparison: no drop in the morning', () => {
    const same = ['a', 'b', 'c', 'd'].map((id) => runner(id, [['2026-12-07', 10], ['2026-12-09', 20], ['2026-12-14', 10]]));
    const morning = build(same);
    expect(morning.previous).toMatchObject({ km: 40, nowKm: 40 });
    expect(find(morning, 'km_change')).toBeUndefined();
    const ranToday = build([...same.slice(0, 3), runner('d', [['2026-12-07', 10], ['2026-12-14', 10], [TODAY, 30]])]);
    expect(ranToday.totals).toMatchObject({ km: 70, runs: 5 });
    expect(ranToday.previous).toMatchObject({ nowKm: 40 });
  });

  it('on its Saturday the rise is not said yet: that day is not over', () => {
    const rise = runner('r', [['2026-12-05', 40], ['2026-12-01', 20], ['2026-12-07', 50]]);
    expect(find(build([rise, ...four()], { week: LAST, today: '2026-12-12' }), 'km_rise')).toBeUndefined();
  });

  it('a pack of three has no number and nobody named; three trainees of a coach do', () => {
    const three = four().slice(0, 3);
    expect(build(three)).toEqual({ week: WEEK, from: WEEK, through: TODAY, complete: false, runners: 3, youthLeftOut: false, hidden: true, totals: null, previous: null, weeks: [], byDay: null, insights: [] });
    expect(ids(build(three, { pack: false }), 'ran')).toEqual(['a', 'b', 'c']);
  });

  it('who ran and who did not, in the order of the names; an academy trainee is only a number where not seen by name', () => {
    const list = [
      ...four().reverse(),
      runner('z', [['2026-12-09', 5]]), // 7 days back is 12-10
      runner('on', [['2026-12-10', 5]]), // ran in the last 7 days, not this week: in neither list
      runner('never', []),
      runner('break', [], { availability: 'injured' }),
      runner('new', [], { joined: '2026-12-12' }),
      runner('ac-ran', [['2026-12-13', 8]], { academy: true }),
      runner('ac-not', [], { academy: true }),
    ];
    const s = build(list, { nameless: (r) => !!r.academy });
    expect(find(s, 'ran')).toMatchObject({ people: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }], others: 1 });
    expect(ids(s, 'no_run')).toEqual(['never', 'z']);
    expect(find(s, 'no_run')).toMatchObject({ days: 7, others: 1 });
    expect(JSON.stringify(s)).not.toContain('Runner ac-');
  });

  it('who ran is without km and runs when they would give away a few unnamed people, or a hidden pack', () => {
    const nameless = (r: GradedRunner) => !!r.academy;
    const away = (n: number, groupId = 'g1') => Array.from({ length: n }, (_, i) => runner(`x${groupId}${i}`, [['2026-12-14', 9]], { academy: true, groupId }));
    const bare = (s: ReturnType<typeof build>) => {
      const people = find(s, 'ran')!.people;
      expect(people.map((p) => p.id)).toEqual(['a', 'b', 'c', 'd']);
      return people.every((p) => !('km' in p) && !('runs' in p));
    };
    const club = { pack: false, wholeClub: true, nameless };
    expect(bare(build(four(), club))).toBe(false);
    expect([1, 3, 4].map((n) => bare(build([...four(), ...away(n)], club)))).toEqual([true, true, false]);
    // Four in the club, two in each pack: each pack's own total still leaves two.
    expect(bare(build([...four(), ...away(2), ...away(4, 'g2').slice(0, 2)], club))).toBe(true);
    expect(bare(build([...four(), ...away(2)], { nameless }))).toBe(true);
    // Whoever did not run is in no total.
    expect(bare(build([...four(), runner('idle', [], { academy: true })], club))).toBe(false);

    const small = (n: number, runs: Runs) => Array.from({ length: n }, (_, i) => runner(`p${i}`, runs, { groupId: 'g2' }));
    const kms = (s: ReturnType<typeof build>) => find(s, 'ran')!.people.filter((p) => 'km' in p || 'runs' in p).length;
    expect(kms(build([...four(), ...small(3, [['2026-12-14', 9]])], club))).toBe(0);
    expect(ids(build([...four(), ...small(3, [['2026-12-14', 9]])], club), 'ran')).toHaveLength(7);
    expect(kms(build([...four(), ...small(4, [['2026-12-14', 9]])], club))).toBe(8);
    expect(kms(build([...four(), ...small(3, [])], club))).toBe(4);
    // A coach's own trainees are all named to them, from any pack.
    expect(kms(build([...four(), ...small(1, [['2026-12-14', 9]])], { pack: false }))).toBe(5);
  });

  it('a week that is over: no run in it is said of the week itself, whatever came after', () => {
    const s = build([...four(), runner('after', [['2026-11-30', 5], ['2026-12-14', 5]])], { week: LAST });
    expect(ids(s, 'no_run')).toEqual(['after']);
    expect(ids(s, 'ran')).toEqual(['a', 'b', 'c', 'd']);
  });

  it('a big rise is said only of a whole week', () => {
    const rise = runner('r', [['2026-11-30', 20], ['2026-12-07', 40]]);
    const little = runner('s', [['2026-11-30', 20], ['2026-12-07', 34]]);
    const low = runner('t', [['2026-11-30', 5], ['2026-12-07', 40]]);
    expect(find(build([rise, little, low, ...four()], { week: LAST }), 'km_rise')).toMatchObject({ people: [{ id: 'r', km: 40, previousKm: 20 }] });
    const now = runner('r', [['2026-12-07', 20], ['2026-12-14', 60]]);
    expect(find(build([now, ...four()]), 'km_rise')).toBeUndefined();
  });

  it('came back: a run after four weeks with none, not after one', () => {
    const back = runner('k', [['2026-12-14', 5]]);
    const oneWeek = runner('m', [['2026-11-20', 5], ['2026-12-14', 5]]);
    const recorded = new Set(['k', 'm']);
    expect(ids(build([back, oneWeek, ...four()], { recorded }), 'came_back')).toEqual(['k']);
    expect(find(build([back, ...four()]), 'came_back')).toBeUndefined(); // nothing says they recorded before
  });

  it('a ride is no run, and nobody is put against the plan by name', () => {
    const r = runner('a', [['2026-12-14', 50]]);
    r.runs[0].activityType = 'cycling';
    const s = build([r], { pack: false });
    expect(s.totals).toMatchObject({ ran: 0, runs: 0 });
    expect(find(s, 'ran')).toBeUndefined();
    expect(JSON.stringify(build(four()).insights)).not.toMatch(/plannedKm|adherence|rank/);
  });
});

describe('computeWeekSummary', () => {
  const athlete = (id: string, over: Record<string, unknown> = {}) => ({
    id, coach_id: COACH_ID, name: `Runner ${id}`, avatar_url: null, group_id: 'g1', is_academy: false, is_youth: false,
    created_at: '2026-01-01T00:00:00Z', status: 'active', approved: true, role: 'athlete', availability: 'active', availability_set_by: null, ...over,
  });
  const act = (id: string, athleteId: string, day: string, km: number) => ({
    id, athlete_id: athleteId, start_time: `${day}T06:00:00Z`, distance: km * 1000, duration: km * 300, moving_duration: null,
    average_pace: 300, average_hr: null, activity_type: 'running', source: 'garmin',
  });
  const easy = (dayOfWeek: number) => ({ dayOfWeek, name: `Easy ${dayOfWeek}`, distanceMinKm: 10, distanceMaxKm: 10, steps: [{ type: 'active', durationType: 'distance', durationValue: 10000 }] });
  const compute = (over: object = {}) => computeWeekSummary(mem.client, { side: 'club', week: WEEK, scope: null, groupId: 'g1', now: new Date('2026-12-16T10:00:00Z'), namesAcademy: false, ...over });

  beforeEach(() => {
    mem = createMemoryDb({ schema: SCHEMA }); clearYouthCache();
    mem.tables.groups.push({ id: 'g1', name: 'Group 1', coach_id: COACH_ID, pace_profile: null });
    for (const [i, w] of [LAST, WEEK].entries()) {
      mem.tables.weekly_plans.push({ id: `p${i}`, coach_id: COACH_ID, athlete_id: null, week_start_date: w, parsed_workouts: { workouts: [easy(0), easy(3), easy(5)] }, created_at: '2026-11-01T00:00:00Z', status: 'pushed' });
    }
    mem.tables.athletes.push(...['a', 'b', 'c', 'd'].map((id) => athlete(id)));
  });

  it('planned and done as in the month: days that are over, and today once it was run', async () => {
    mem.tables.athlete_activities.push(act('1', 'a', '2026-12-13', 10), act('2', 'a', '2026-12-16', 10), act('3', 'b', '2026-12-06', 10));
    // Sunday's for each of four, and today's for whoever ran it. Friday is to come.
    expect((await compute()).totals).toMatchObject({ sessionsPlanned: 5, sessionsDone: 2, plannedKm: 50, km: 20, ran: 1 });
    expect((await compute({ week: LAST })).totals).toMatchObject({ sessionsPlanned: 12, sessionsDone: 1, km: 10 });
    expect((await compute({ week: null })).week).toBe(WEEK);
  });

  it('a youth is in none of it, and can take a pack under four', async () => {
    mem.tables.athletes[0].is_youth = true;
    mem.tables.athlete_activities.push(act('1', 'a', '2026-12-13', 10));
    const s = await compute();
    expect(s).toMatchObject({ runners: 3, youthLeftOut: true, hidden: true, insights: [] });
    expect(JSON.stringify(s)).not.toContain('Runner a');
  });

  it('an academy coach\'s side is their own trainees only', async () => {
    mem.tables.athlete_activities.push(act('1', 'a', '2026-12-13', 10), act('2', 'b', '2026-12-13', 10));
    const s = await compute({ side: 'academy', groupId: null, scope: new Set(['a']) });
    expect(s.runners).toBe(1);
    expect(JSON.stringify(s)).not.toContain('Runner b');
  });

  it('the club\'s whole list says no km when one of its packs is under four', async () => {
    mem.tables.groups.push({ id: 'g2', name: 'Group 2', coach_id: COACH_ID, pace_profile: null });
    mem.tables.athletes.push(athlete('e', { group_id: 'g2' }));
    mem.tables.athlete_activities.push(act('1', 'a', '2026-12-13', 10), act('2', 'e', '2026-12-13', 7));
    const ran = (s: Awaited<ReturnType<typeof compute>>) => s.insights.find((i) => i.code === 'ran');
    expect(ran(await compute({ groupId: null }))).toEqual({ code: 'ran', others: 0, people: ['a', 'e'].map((id) => ({ id, name: `Runner ${id}`, avatarUrl: null, pack: id === 'a' ? 1 : 2 })) });
    expect(ran(await compute())).toMatchObject({ people: [{ id: 'a', km: 10, runs: 1 }] });
  });

  it('came back is read from four weeks back', async () => {
    Object.assign(mem.tables.athletes[0], { garmin_connected_at: '2026-02-01T00:00:00Z' });
    Object.assign(mem.tables.athletes[1], { garmin_connected_at: '2026-02-01T00:00:00Z' });
    mem.tables.athlete_activities.push(act('1', 'a', '2026-08-01', 5), act('2', 'a', '2026-12-14', 5), act('3', 'b', '2026-11-16', 5), act('4', 'b', '2026-12-14', 5));
    expect((await compute()).insights.find((i) => i.code === 'came_back')).toMatchObject({ people: [{ id: 'a', runs: 1 }], others: 0 });
  });
});

describe('GET /api/coach/month-summary?week=', () => {
  it('has a switch of its own, asks for a Sunday that has come, and keeps the month\'s gates', async () => {
    vi.resetModules();
    vi.useFakeTimers({ now: new Date('2026-12-16T10:00:00Z'), toFake: ['Date'] });
    try {
      const on = new Set(['native_coach_month']);
      const caller = { athleteId: 'c1', isStaff: true, isSuperUser: false, role: 'coach', roles: ['coach'] };
      const compute = vi.fn(async () => ({ week: WEEK }));
      vi.doMock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller }) }));
      vi.doMock('@/lib/features/server', () => ({ isFeatureEnabled: async (k: string) => on.has(k) }));
      vi.doMock('@/lib/coach/month-summary', () => ({ clubPacks: async () => [{ id: 'g1', number: 1 }], computeMonthSummary: async () => ({ month: '2026-12' }) }));
      vi.doMock('@/lib/coach/week-summary', async (orig) => ({ ...(await orig<object>()), computeWeekSummary: compute }));
      const { GET } = await import('@/app/api/coach/month-summary/route');
      const call = (q: string) => GET(new Request(`https://x.test/api/coach/month-summary${q}`));

      expect((await call(`?week=${WEEK}`)).status).toBe(404);
      expect((await call('')).status).toBe(200);
      on.clear(); on.add('native_coach_week_summary');
      expect((await call('')).status).toBe(404);
      for (const bad of ['?week=', '?week=2026-12-14', '?week=2026-12-20', `?week=${WEEK}&month=2026-12`, `?week=${WEEK}&pack=a;b`]) expect((await call(bad)).status, bad).toBe(400);
      expect((await call(`?week=${WEEK}&side=academy`)).status).toBe(403);
      expect((await call(`?week=${WEEK}&pack=other`)).status).toBe(404);
      expect(compute).not.toHaveBeenCalled();
      const ok = await call(`?week=${WEEK}&pack=g1`);
      expect(await ok.json()).toEqual({ side: 'club', sides: ['club'], packs: [{ id: 'g1', number: 1 }], pack: 'g1', week: WEEK });
      expect(ok.headers.get('cache-control')).toBe('private, no-store');
      expect(compute).toHaveBeenCalledWith(expect.anything(), { side: 'club', week: WEEK, scope: null, groupId: 'g1', namesAcademy: false });
    } finally { vi.useRealTimers(); }
  });
});
