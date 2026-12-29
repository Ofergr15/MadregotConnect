import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import type { ParsedWorkout } from '@/lib/ai/types';
import { COACH_ID } from '@/lib/constants';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { addDaysToDateStr } from '@/lib/utils';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * The pack's week and the club summary with a morning and an evening workout on one day of the club's week: both counted from
 * SECOND_WORKOUT_CLUB_FROM on. The first block holds the answers while the dates are not set; its snapshot was made by this very
 * file on d13db3ebd. Synthetic data only.
 */
vi.hoisted(() => { process.env.TZ = 'UTC'; });
vi.setConfig({ testTimeout: 60_000 });
const start = vi.hoisted(() => ({ own: null as string | null, club: null as string | null }));
vi.mock('@/lib/plans/second-workout-from', () => ({ get SECOND_WORKOUT_FROM() { return start.own; }, SECOND_WORKOUT_SHOWN_FROM: null }));
vi.mock('@/lib/plans/second-workout-club-from', () => ({ get SECOND_WORKOUT_CLUB_FROM() { return start.club; } }));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
let down = false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const PACK = uid(), RUNNERS = [uid(), uid(), uid(), uid()], WEEK = '2026-12-27', TUE = '2026-12-29', WED = '2026-12-30';
type W = [day: number, partKind: string, km: number, more?: object];
const week = (...list: W[]) => normalizeParsedWorkouts({
  workouts: list.map(([dayOfWeek, partKind, km, more], i) => ({
    dayOfWeek, name: `${km}`, description: '', partKind, partIndex: i + 1, distanceMinKm: km, distanceMaxKm: km,
    steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: km * 1000, targetType: 'no_target' }], ...more,
  })),
}) as unknown as { workouts: ParsedWorkout[] };
/** Tuesday 10 and 6 to 8; Friday (not due on Thursday) 12 and 5. */
const TWO: W[] = [[2, 'morning', 10], [2, 'evening', 6, { distanceMaxKm: 8 }], [5, 'morning', 12], [5, 'evening', 5]];
const plan = (parsed_workouts: { workouts: ParsedWorkout[] }, week_start_date = WEEK) => {
  const row = { id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date, status: 'pushed', created_at: '2026-12-19T10:00:00Z', parsed_workouts };
  db.tables.weekly_plans.push(row);
  return row;
};
/** A run; `i`: matched to that workout of the plan. */
const ran = (athlete_id: string, date: string, hour: string, km: number, i?: number, p = db.tables.weekly_plans[0]) => {
  const id = uid();
  db.tables.athlete_activities.push({ id, athlete_id, start_time: `${date}T${hour}:00:00Z`, distance: km * 1000, duration: km * 300, moving_duration: km * 300, average_pace: 300,
    activity_type: 'running', source: 'garmin', garmin_activity_id: db.tables.athlete_activities.length + 1 });
  if (i !== undefined) db.tables.activity_plan_matches.push({ id: uid(), activity_id: id, athlete_id, weekly_plan_id: p.id, workout_key: p.parsed_workouts.workouts[i].workoutKey, group_number: 1, match_method: 'auto', score: 90 });
};
const member = (id: string, more: object = {}) => db.tables.athletes.push({ id, coach_id: COACH_ID, name: 'R', group_id: PACK, status: 'active', approved: true, created_at: '2025-01-01T00:00:00Z', ...more });
const movedOn = () => db.tables.feature_enablements.push({ feature: 'athlete_moved_workout_in_packs', scope_type: 'club', scope_id: '*', enabled: true, set_at: '2026-12-01T00:00:00Z' });
const pack = async () => (await (await import('@/lib/club/pack-week')).loadPackWeekAggregate(db.client, PACK, { drafts: true }))!;
const club = async () => (await (await import('@/lib/club/summary')).loadClubSummary(db.client, { isStaff: true } as never)).adherence.byPack[0].pct;
const [BOTH, FIRST, NONE, LOOSE] = RUNNERS;
const fourWays = () => {
  ran(BOTH, TUE, '05', 10, 0); ran(BOTH, TUE, '16', 6, 1);
  ran(FIRST, TUE, '05', 10, 0);
  ran(LOOSE, TUE, '05', 9);
};
const on = () => { start.own = start.club = WEEK; };

beforeAll(async () => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T09:00:00+02:00') }); await import('@/lib/club/summary'); }, 120_000);
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
  start.own = start.club = null; down = false;
  db = createMemoryDb({ schema: SCHEMA, maxRows: 1000, fail: (q) => (down && q.table === 'activity_plan_matches' ? { message: 'down' } : null) });
  db.tables.groups.push({ id: PACK, name: 'Group 1', coach_id: COACH_ID });
  for (const id of RUNNERS) member(id);
});

describe('no start date: to the letter as before', () => {
  const CASES: Record<string, () => void> = {
    'nothing was run': () => { plan(week(...TWO)); },
    'four ways': () => { plan(week(...TWO)); fourWays(); },
    'the second only, and one on another day': () => { plan(week(...TWO)); ran(BOTH, TUE, '16', 6, 1); ran(FIRST, WED, '05', 10, 0); },
    'two main parts': () => { plan(week([2, 'main', 10], [2, 'main', 6])); ran(BOTH, TUE, '05', 10, 0); },
    'one workout a day': () => { plan(week([2, 'single', 10], [4, 'single', 8])); ran(BOTH, TUE, '05', 10, 0); ran(FIRST, WED, '05', 10, 0); },
    'the matches were not read': () => { plan(week(...TWO)); fourWays(); down = true; },
  };
  it.each<[string, string | null, string | null]>([['none', null, null], ["only a trainee's own week", WEEK, null], ["only the club's", null, WEEK], ["the club's, after this week", WEEK, '2027-01-03']])('%s', async (_n, own, theirs) => {
    const seen: Record<string, unknown> = {};
    for (const moved of [false, true]) for (const [name, make] of Object.entries(CASES)) {
      for (const t of ['weekly_plans', 'athlete_activities', 'activity_plan_matches', 'feature_enablements']) db.tables[t].length = 0;
      start.own = own; start.club = theirs; down = false;
      make(); if (moved) movedOn();
      const { packId, ...numbers } = await pack();
      expect(packId).toBe(PACK);
      seen[`${name}${moved ? ', the switch for a moved workout on' : ''}`] = JSON.stringify([numbers, await club()]);
    }
    expect(seen).toMatchSnapshot();
  });
  it('with no date and the switch off the matches are not even asked for', async () => {
    plan(week(...TWO)); fourWays();
    await pack(); await club();
    expect(db.log.filter((q) => q.table === 'activity_plan_matches')).toEqual([]);
  });
});

describe('from the start date on', () => {
  beforeEach(on);
  it.each([false, true])('both count, by whose the run is; one nobody can place is in neither count (moved switch %s)', async (moved) => {
    if (moved) movedOn();
    plan(week(...TWO)); fourWays();
    // Tuesday: 2 of 2, 1 of 2, 0 of 2, and the loose run says nothing of its day.
    expect(await pack()).toMatchObject({ sessionsPlanned: 6, sessionsDone: 3, sessionsDonePct: 50, kmDone: 35 });
    expect((await club()).at(-1)).toBe(50);
  });
  it('the planned km hold both, with the low and high ends, of days still to come too', async () => {
    plan(week(...TWO));
    // 10 + (6 to 8) + 12 + 5, four members.
    expect(await pack()).toMatchObject({ sessionsPlanned: 8, sessionsDone: 0, kmPlanned: 136, kmPlannedMin: 132, kmPlannedMax: 140 });
    expect((await pack()).trend!.at(-1)).toMatchObject({ kmPlanned: 136, kmPlannedMin: 132, kmPlannedMax: 140 });
  });
  it('the evening one alone: it is done and the morning one is missed', async () => {
    plan(week(...TWO)); ran(BOTH, TUE, '16', 6, 1);
    expect(await pack()).toMatchObject({ sessionsPlanned: 8, sessionsDone: 1 });
  });
  it('an optional one is in no count and no km; two main parts are one practice', async () => {
    plan(week([2, 'morning', 10], [2, 'evening', 6, { optional: true }]));
    expect(await pack()).toMatchObject({ sessionsPlanned: 4, kmPlanned: 40 });
    db.tables.weekly_plans.length = 0;
    plan(week([2, 'main', 10], [2, 'main', 6]));
    expect(await pack()).toMatchObject({ sessionsPlanned: 4, kmPlanned: 40 });
  });
  it('a day before they joined is not theirs, neither of its workouts', async () => {
    db.tables.athletes[0].created_at = `${WED}T05:00:00Z`;
    plan(week(...TWO));
    expect(await pack()).toMatchObject({ sessionsPlanned: 6, kmPlanned: 119 });
  });
  it('a day before the date stays one a day, in the same week', async () => {
    start.club = WED;
    plan(week(...TWO));
    expect(await pack()).toMatchObject({ sessionsPlanned: 4, kmPlanned: (10 + 12 + 5) * 4 });
  });
  it('a week with one workout a day: a moved one still counts only with its switch', async () => {
    plan(week([2, 'single', 10])); ran(BOTH, WED, '05', 10, 0);
    expect(await pack()).toMatchObject({ sessionsPlanned: 4, sessionsDone: 0 });
    movedOn();
    expect(await pack()).toMatchObject({ sessionsPlanned: 4, sessionsDone: 1 });
  });
  it('fewer than four members: hidden, and no match is read', async () => {
    db.tables.athletes.length = 3;
    plan(week(...TWO)); fourWays();
    expect(await pack()).toMatchObject({ hidden: true, sessionsPlanned: null, sessionsDone: null, kmPlanned: null, trend: null });
    expect(db.log.filter((q) => q.table === 'activity_plan_matches')).toEqual([]);
  });
  it('the matches were not read: the sessions are not known, never not done; the planned km are', async () => {
    plan(week(...TWO)); fourWays();
    plan(week([2, 'single', 10]), '2026-12-20');
    down = true;
    expect(await pack()).toMatchObject({ hidden: false, sessionsPlanned: null, sessionsDone: null, sessionsDonePct: null, kmPlanned: 136, kmDone: 35, ranThisWeek: 3 });
    // The week before is before the date: its percentage stays.
    expect((await club()).slice(-2)).toEqual([0, null]);
  });
  it('the matches were not read, one workout a day: as before', async () => {
    plan(week([2, 'single', 10])); ran(BOTH, TUE, '05', 10, 0); down = true;
    expect(await pack()).toMatchObject({ sessionsPlanned: 4, sessionsDone: 1 });
  });
  it('a big club: asked a hundred runners at a time, and past the first thousand rows', async () => {
    const weeks = [-28, -21, -14, -7, 0].map((n) => addDaysToDateStr(WEEK, n));
    start.own = start.club = weeks[0];
    for (let i = 0; i < 126; i += 1) member(uid());
    for (const w of weeks) {
      const p = plan(week([1, 'morning', 10], [1, 'evening', 6], [2, 'morning', 10], [2, 'evening', 6]), w);
      for (const a of db.tables.athletes) for (const i of [0, 1, 2, 3]) ran(a.id, addDaysToDateStr(w, i < 2 ? 1 : 2), i % 2 ? '16' : '05', i % 2 ? 6 : 10, i, p);
    }
    expect((await pack()).sessionsDone).toBe(130 * 4);
    expect((await club()).slice(-5)).toEqual([100, 100, 100, 100, 100]);
    const { readWorkoutTies } = await import('@/lib/club/pack-week');
    const sizes: number[] = [];
    const from = db.client.from.bind(db.client);
    const spy = { ...db.client, from: (t: string) => { const q = from(t) as { in: (c: string, v: unknown[]) => unknown }; const was = q.in.bind(q); q.in = (c, v) => { if (c === 'athlete_id') sizes.push(v.length); return was(c, v); }; return q; } };
    await readWorkoutTies(spy as never, db.tables.weekly_plans as never, db.tables.athletes.map((a) => a.id));
    expect(Math.max(...sizes)).toBe(100);
    expect(sizes).toContain(30);
  });
});

describe('packs that run different km, and nobody knows which pack is which', () => {
  const at = (evening: number) => week([2, 'morning', 10], [2, 'evening', evening]);
  const version = { ...at(6), group2: at(5), group3: at(4) };
  const share = async () => {
    const { runnerWeekReader } = await import('@/lib/academy/pack-week');
    return runnerWeekReader({ versionOf: () => 1, refs: null } as never, { groupOn: () => 'g', error: null } as never)(version, { id: 'r' }, WEEK).noKmShare;
  };
  it('they differ in the evening only: no share of the km from the date on; before it the evening is not in the km', async () => {
    expect(await share()).toBe(false);
    on();
    expect(await share()).toBe(true);
    start.club = '2027-01-03';
    expect(await share()).toBe(false);
  });
});
