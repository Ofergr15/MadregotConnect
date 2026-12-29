// Item 169: the week of 27.12.2026 to 2.1.2027, walked at the hours where a day, a week, a month and the year turn.
// The real routes over one in-memory database. Synthetic people only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb, uid } from './helpers/memory-db';

let db: ReturnType<typeof createMemoryDb>;
const h = vi.hoisted(() => ({ who: '' as string }));
const user = () => ({ athleteId: h.who, role: 'runner', roles: [], isStaff: false, isSuperUser: false, email: 'x@example.test', name: 'x' });
vi.mock('next/cache', () => ({ revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => ({}), notifyAthletes: async () => [], localesForAthletes: async () => new Map(), subscriptionsForAthletes: async () => [] }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: user() }), requireMember: async () => null }));

const { NextRequest } = await import('next/server');
const boardRoute = await import('@/app/api/plans/week/route');
const homeRoute = await import('@/app/api/dashboard/weekly/route');
const summaryRoute = await import('@/app/api/athletes/summary/route');
const statsRoute = await import('@/app/api/athletes/[id]/stats/route');
const volumeRoute = await import('@/app/api/athletes/volume-history/route');
const { matchAthleteActivities } = await import('@/lib/plans/match-athlete-activities');
const { missingForAthletes } = await import('@/lib/watch/missing');
const { pendingWorkouts } = await import('@/lib/watch/pending');
const { clearYouthCache } = await import('@/lib/youth/world');
const { defaultPublishAt, israelWallToUtc } = await import('@/lib/plan-builder/schedule');
const { isLatePublish } = await import('@/lib/plan-builder/server');
const { firstDayToSend, formatPlanWeekRange, getDisplayWeekStart } = await import('@/lib/plans/workout-parsing');
const { nextRecurrence } = await import('@/lib/notifications/scheduling');
const { previousCompletedMonthRange } = await import('@/lib/badges/award-engine');
const { israelMonthRange } = await import('@/lib/records/period');
const { storyWindow, weekLabel } = await import('@/lib/week-story/model');
const { lastClosedWindow } = await import('@/lib/week-story/summary');
const { buildPlanWeek, israelWallNow } = await import('@/lib/athletes/plan-week');
const { dayKeyRelation, israelNow, israelToday, planWeekStartOf } = await import('@/lib/utils');
const { parseDay } = await import('@/lib/web-admin/plan-table');

const [PACK, NO_PACK, TRAINEE] = ['1', '2', '3'].map((n) => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`);
const WEEK = '2026-12-27', NEXT = '2027-01-03';
const SCHEMA = Object.fromEntries(Object.entries((expected as unknown as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));

/** What each hour is, in Israel. `shown` = the week the home opens on, `km` = the Monday of the watch's week. */
const HOURS = [
  { name: 'Wed 30.12 08:00', at: '2026-12-30T08:00:00+02:00', today: '2026-12-30', shown: WEEK, km: '2026-12-28' },
  { name: 'Thu 31.12 23:30', at: '2026-12-31T23:30:00+02:00', today: '2026-12-31', shown: WEEK, km: '2026-12-28' },
  { name: 'Fri 1.1 00:30', at: '2027-01-01T00:30:00+02:00', today: '2027-01-01', shown: WEEK, km: '2026-12-28' },
  { name: 'Fri 1.1 12:00', at: '2027-01-01T12:00:00+02:00', today: '2027-01-01', shown: WEEK, km: '2026-12-28' },
  { name: 'Sat 2.1 14:00', at: '2027-01-02T14:00:00+02:00', today: '2027-01-02', shown: WEEK, km: '2026-12-28' },
  { name: 'Sat 2.1 20:05', at: '2027-01-02T20:05:00+02:00', today: '2027-01-02', shown: NEXT, km: '2026-12-28' },
  { name: 'Sun 3.1 00:30', at: '2027-01-03T00:30:00+02:00', today: '2027-01-03', shown: NEXT, km: '2026-12-28' },
] as const;
type Hour = (typeof HOURS)[number];
const EACH = HOURS.map((x) => [x.name, x] as const);

/** A run on the runner's own clock, as the watch writes it. */
const RUNS: Array<[string, number]> = [['2026-12-20T07:00:00', 6], ['2026-12-27T07:00:00', 9], ['2026-12-29T19:00:00', 10], ['2026-12-31T23:10:00', 7], ['2027-01-01T00:10:00', 5], ['2027-01-02T07:00:00', 20]];
/** The runs which are over at this hour. */
const upTo = (x: Hour) => RUNS.filter(([start]) => Date.parse(`${start}+02:00`) < Date.parse(x.at));
const km = (runs: Array<[string, number]>, from: string, to = '9999') => runs.filter(([s]) => s.slice(0, 10) >= from && s.slice(0, 10) <= to).reduce((n, [, k]) => n + k, 0);

const workout = (dayOfWeek: number, name: string) => ({ dayOfWeek, name, workoutKey: `day-${dayOfWeek}-part-1-single`, steps: [{ order: 1, type: 'interval', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }] });
const packs = (workouts: object[]) => ({ group1: { workouts }, group2: { workouts }, group3: { workouts } });
const plan = (week: string, workouts: object[], athlete_id: string | null = null) => {
  const id = uid(), at = '2026-12-26T10:00:00Z';
  db.tables.weekly_plans.push({ id, coach_id: COACH_ID, week_start_date: week, athlete_id, status: 'pushed', created_at: at, original_input: '', parsed_workouts: athlete_id ? { workouts } : packs(workouts) });
  db.tables.weekly_plan_versions.push({ id: uid(), week_start: week, athlete_id, plan_id: id, version: 1, state: 'published', published_at: at, body: { workouts }, source: {} });
  return id;
};
const person = (id: string, group_id: string | null, o: object = {}) => db.tables.athletes.push({ id, coach_id: COACH_ID, name: id[0], role: 'runner', status: 'active', approved: true, is_academy: false, is_youth: false, group_id, birth_date: '1990-01-01', garmin_auth: null, garmin_authed_at: '2026-10-01T08:00:00Z', has_garmin: false, notification_prefs: null, ...o });
const ran = (who: string, runs: Array<[string, number]>) => runs.forEach(([start, k], i) => db.tables.athlete_activities.push({ id: uid(), garmin_activity_id: 1000 + i, athlete_id: who, activity_type: 'running', activity_name: 'run', start_time: `${start}+00:00`, distance: k * 1000, duration: k * 330 }));

const get = async (who: string, call: () => Promise<Response>) => { h.who = who; const r = await call(); expect(r.status).toBe(200); return r.json(); };
const home = (who: string) => get(who, () => homeRoute.GET(new NextRequest('http://x/api/dashboard/weekly')) as Promise<Response>);
const board = (who: string, week: string) => get(who, () => boardRoute.GET(new NextRequest(`http://x/api/plans/week?weekStart=${week}&lane=mine`)) as Promise<Response>);
const names = (r: { sessions?: Array<{ dayOfWeek: number; name: string }> }) => (r.sessions ?? []).map((s) => `${s.dayOfWeek} ${s.name}`);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(HOURS[0].at) });
  for (const k of ['info', 'warn'] as const) vi.spyOn(console, k).mockImplementation(() => {});
  clearYouthCache();
  db = createMemoryDb({ schema: { ...SCHEMA, athletes: [...SCHEMA.athletes, 'has_garmin'] } });
  Object.assign(db.client, { rpc: async () => ({ data: null, error: { code: 'PGRST202', message: 'no function' } }) });
  ['SUB 2:30', 'SUB 2:35', 'SUB 2:45'].forEach((marathonGoal, i) => db.tables.groups.push({ id: `g${i + 1}`, name: `Group ${i + 1}`, coach_id: COACH_ID, pace_profile: { marathonGoal }, created_at: `2026-01-0${i + 1}` }));
  person(PACK, 'g1'); person(NO_PACK, null); person(TRAINEE, 'g2', { is_academy: true });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe.each(EACH)('%s', (_name, x) => {
  beforeEach(() => { vi.setSystemTime(new Date(x.at)); });

  it('the day, the week that is shown and the plan week', () => {
    expect(israelToday()).toBe(x.today);
    expect(getDisplayWeekStart(new Date())).toBe(x.shown);
    expect(planWeekStartOf()).toBe(x.today === NEXT ? NEXT : WEEK);
  });

  it('home opens on the right week, for a pack, for nobody\'s pack and for a trainee with a week of their own', async () => {
    plan(WEEK, [workout(4, 'thursday'), workout(5, 'friday')]); plan(NEXT, [workout(0, 'sunday')]);
    plan(WEEK, [workout(5, 'own friday')], TRAINEE); plan(NEXT, [workout(1, 'own monday')], TRAINEE);
    const club = x.shown === WEEK ? ['4 thursday', '5 friday'] : ['0 sunday'];
    for (const who of [PACK, NO_PACK]) {
      const r = await home(who);
      expect([r.currentWeekStart, names(r)]).toEqual([x.shown, club]);
    }
    const own = await home(TRAINEE);
    expect([own.currentWeekStart, names(own)]).toEqual([x.shown, x.shown === WEEK ? ['5 own friday'] : ['1 own monday']]);
    // The board by its own week: both weeks stay what they are at every hour.
    expect(names(await board(PACK, WEEK))).toEqual(['4 thursday', '5 friday']);
    expect(names(await board(PACK, NEXT))).toEqual(['0 sunday']);
    expect(names(await board(TRAINEE, WEEK))).toEqual(['5 own friday']);
  });

  it('week km, month, year and streak', async () => {
    const runs = upTo(x); ran(PACK, runs);
    const month = x.today.slice(0, 7), year = x.today.slice(0, 4);
    for (const [q, from] of [['', x.km], ['&week=plan', x.today === NEXT ? NEXT : WEEK]] as const) {
      const s = await get(PACK, () => summaryRoute.GET(new NextRequest(`http://x/api/athletes/summary?athleteId=${PACK}${q}`)) as Promise<Response>);
      expect([q, s.thisWeek.km, s.thisMonthRuns]).toEqual([q, km(runs, from), runs.filter(([d]) => d.startsWith(month)).length]);
      // Every week from 20.12 has a run: in Monday weeks 14.12, 21.12 and 28.12, in Sunday weeks 20.12 and 27.12.
      expect(s.weekStreak).toBe(q ? 2 : 3);
      const st = await get(PACK, () => statsRoute.GET(new NextRequest(`http://x/s?weeks=10${q}`), { params: Promise.resolve({ id: PACK }) }) as Promise<Response>);
      expect([st.year, st.yearKm, st.monthKm, st.thisWeek.km, st.currentWeekStart]).toEqual([Number(year), km(runs, `${year}-01-01`), km(runs, `${month}-01`), km(runs, from), from]);
      const v = await get(PACK, () => volumeRoute.GET(new NextRequest(`http://x/v?athleteId=${PACK}&weeks=4${q}`)) as Promise<Response>);
      const rows = (v.series ?? v.weeks) as Array<{ weekStart: string; km: number }>;
      expect(rows.map((r) => r.weekStart)).toEqual([...rows.map((r) => r.weekStart)].sort());
      expect([rows.at(-1)!.weekStart, rows.at(-1)!.km]).toEqual([from, km(runs, from)]);
    }
  });

  it('the Sunday week of the home strip: today\'s place in it and each run on its day', () => {
    const w = buildPlanWeek(upTo(x).map(([start, k], i) => ({ id: String(i), activity_type: 'running', start_time: `${start}+00:00`, distance: k * 1000, duration: 1800 })) as never, israelWallNow());
    expect([w.weekStart, w.today]).toEqual([x.today === NEXT ? NEXT : WEEK, israelNow().weekday]);
    const days = (from: string) => Array.from({ length: 7 }, (_, d) => km(upTo(x), new Date(Date.parse(`${from}T12:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10), new Date(Date.parse(`${from}T12:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10)));
    expect(w.days).toEqual(days(w.weekStart));
  });
});

describe('the run finds its day', () => {
  it('31.12 at 23:10 is Thursday\'s and 1.1 at 00:10 is Friday\'s, for a pack and for an own week', async () => {
    vi.setSystemTime(new Date('2027-01-02T14:00:00+02:00'));
    plan(WEEK, [workout(4, 'thursday'), workout(5, 'friday')]); plan(WEEK, [workout(4, 'own thursday'), workout(5, 'own friday')], TRAINEE);
    for (const who of [PACK, TRAINEE]) {
      ran(who, [['2026-12-31T23:10:00', 8], ['2027-01-01T00:10:00', 8]]);
      await matchAthleteActivities(db.client as never, who);
      const of = (day: string) => db.tables.athlete_activities.find((a) => a.athlete_id === who && String(a.start_time).startsWith(day))!.id;
      const key = (day: string) => db.tables.activity_plan_matches.find((m) => m.activity_id === of(day))?.workout_key;
      expect([key('2026-12-31'), key('2027-01-01')]).toEqual(['day-4-part-1-single', 'day-5-part-1-single']);
    }
  });
});

describe('the watch', () => {
  it('a day after 1.1 is asked for with its own year, and the week starts to go from today on', async () => {
    const id = plan(WEEK, [workout(3, 'wednesday'), workout(5, 'friday'), workout(6, 'saturday')]);
    db.tables.workout_deliveries.push({ id: uid(), athlete_id: NO_PACK, plan_id: id, workout_date: '2026-12-28', status: 'success' });
    const me = db.tables.athletes.find((a) => a.id === PACK)!;
    const from = async (day: string) => (await missingForAthletes([me as never], WEEK, day, db.client as never, { orThrow: true })).get(PACK)!.expected;
    expect(await from('2026-12-30')).toEqual(['2026-12-30', '2027-01-01', '2027-01-02']);
    expect(await from('2027-01-01')).toEqual(['2027-01-01', '2027-01-02']);
    const planned = [workout(3, 'wednesday'), workout(5, 'friday')] as never;
    expect(firstDayToSend(planned, WEEK, '2026-12-31')).toBe('2027-01-01');
  });

  it.each([['2026-12-31T23:30:00+02:00', '2026-12-30', '2027-01-07'], ['2027-01-01T00:30:00+02:00', '2026-12-31', '2027-01-08']])('the Apple Watch at %s asks for the days around today', async (iso, from, to) => {
    expect((await pendingWorkouts(db.client as never, PACK, new Date(iso))).window).toEqual({ from, to });
  });
});

describe('publish at an hour', () => {
  it('an hour of 1.1 is that hour in Israel, and is not late before a day has passed', () => {
    expect(israelWallToUtc('2027-01-01', 0)).toBe('2026-12-31T22:00:00.000Z');
    expect(israelWallToUtc('2027-01-01', 7)).toBe('2027-01-01T05:00:00.000Z');
    const at = Date.parse(defaultPublishAt(NEXT));
    expect(israelToday(new Date(at)) >= '2026-12-27' && israelToday(new Date(at)) <= '2027-01-02').toBe(true);
    const v = { state: 'scheduled' as const, publish_at: '2026-12-31T22:00:00.000Z' };
    expect(isLatePublish(v, new Date('2027-01-01T00:05:00+02:00'))).toBe(false);
  });

  it('what repeats goes on over the end of the year', () => {
    expect(nextRecurrence('2026-12-31T06:00:00Z', 1, 'day', Date.parse('2026-12-31T06:00:01Z'))).toBe('2027-01-01T06:00:00.000Z');
    expect(nextRecurrence('2026-12-27T06:00:00Z', 1, 'week', Date.parse('2026-12-31T22:30:00Z'))).toBe('2027-01-03T06:00:00.000Z');
  });
});

describe('titles, "last week" and months', () => {
  it('the week\'s title has both months, and no other week\'s', () => {
    expect(formatPlanWeekRange(WEEK)).toBe('27.12 – 02.01');
    expect(weekLabel(storyWindow('2027-01-02', 14)!)).toBe('27.12–2.1');
    expect(weekLabel(storyWindow('2027-01-03', 0)!)).toBe('27.12–2.1');
  });

  it('"last week" on Friday is the week before, and from Sunday morning the one with 1.1 when weeks begin on Sunday', () => {
    expect(lastClosedWindow('2027-01-01', 12)).toEqual({ weekStart: '2026-12-21', weekEnd: '2026-12-27' });
    expect(lastClosedWindow('2027-01-01', 12, 0)).toEqual({ weekStart: '2026-12-20', weekEnd: '2026-12-26' });
    expect(lastClosedWindow('2027-01-03', 0, 0)).toEqual({ weekStart: WEEK, weekEnd: '2027-01-02' });
  });

  it('yesterday of 1.1 is 31.12, and the month before January is December of the old year', () => {
    const at = new Date('2027-01-01T00:30:00+02:00');
    expect([dayKeyRelation('2026-12-31', at), dayKeyRelation('2027-01-01', at)]).toEqual(['yesterday', 'today']);
    expect(previousCompletedMonthRange(at)).toMatchObject({ firstDayStr: '2026-12-01', lastDayStr: '2026-12-31', nextMonthFirstStr: '2027-01-01' });
    expect(israelMonthRange(at)).toMatchObject({ start: '2027-01-01', end: '2027-01-31', daysLeft: 30 });
    expect(israelMonthRange(new Date('2026-12-31T23:30:00+02:00'))).toMatchObject({ start: '2026-12-01', daysLeft: 0 });
  });

  it('a date with no year, written in the coach\'s table, is of the week it stands in', () => {
    expect([parseDay('31/12', WEEK), parseDay('1/1', WEEK), parseDay('2.1', WEEK), parseDay('3.1', WEEK)]).toEqual([4, 5, 6, null]);
  });
});
