import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { laneReferences, referenceFromGoal } from '@/lib/academy/senior-pick';
import { COACH_ID } from '@/lib/constants';
import { LOAD_VERSION, shiftDate } from '@/lib/academy/load';
import { BACKFILL_DAYS } from '@/lib/academy/load-server';
import {
  activityLoadBreakdown, athleteLoads, ensureActivityLoads, hasActivityLoadsTable, isStale, loadDailyRows, plannedLoads, rhrOn, sweepActivityLoads,
} from '@/lib/academy/load-server';
import { clearYouthCache } from '@/lib/youth/world';
import { createMemoryDb, uid } from './helpers/memory-db';
import { failingReads } from './helpers/failing-reads';
import { repriceAthlete } from '@/lib/academy/reprice-server';

// Every week here follows the no-club-week rule (lib/plans/club-week-from.ts).
vi.mock('@/lib/plans/club-week-from', () => ({ CLUB_WEEK_RULE_FROM: '2000-01-02' }));

/**
 * The load engine against a database (helpers/memory-db): pricing what is missing or
 * stale and storing it (migration 142), the in-memory path before 142 is pasted, view-as
 * writing nothing, the nightly sweep, and the planned load of the trainee's OWN week.
 */

const TODAY = '2026-10-13';

const SCHEMA = {
  athlete_activities: ['id', 'athlete_id', 'start_time', 'activity_type', 'distance', 'duration', 'moving_duration', 'average_hr', 'max_hr', 'laps', 'splits', 'source'],
  academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'excluded_reason', 'status'],
  athlete_wellness: ['athlete_id', 'date', 'resting_hr', 'sleep_seconds'],
  athletes: ['id', 'group_id', 'name', 'is_test_account', 'status', 'is_academy', 'is_youth'],
  groups: ['id', 'name', 'coach_id', 'pace_profile'],
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
  // What tells a sent week from a draft (lib/plans/given-plan.ts).
  weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'source'],
  workout_deliveries: ['plan_id'],
  activity_plan_matches: ['weekly_plan_id', 'workout_key'],
};
const LOADS = ['activity_id', 'athlete_id', 'activity_date', 'load', 'source', 'threshold_sec', 'basis_test_date', 'formula_version', 'computed_at'];

function setup(opts: { withTable?: boolean } = {}) {
  const schema: Record<string, string[]> = { ...SCHEMA };
  if (opts.withTable !== false) schema.activity_loads = LOADS;
  const db = createMemoryDb({ schema });
  const athlete = uid();
  db.tables.athletes.push({ id: athlete, group_id: null, name: 'Shahar' });
  return { ...db, athlete };
}

/** An easy run of `km` at `pace` sec/km, as per-km splits. */
function addRun(db: ReturnType<typeof setup>, date: string, km = 8, pace = 330, extra: Record<string, unknown> = {}) {
  const id = uid();
  db.tables.athlete_activities.push({
    id, athlete_id: db.athlete, start_time: `${date}T07:00:00`, activity_type: 'running',
    distance: km * 1000, duration: km * pace, moving_duration: km * pace, average_hr: 148, max_hr: 175,
    laps: null, splits: Array.from({ length: km }, () => ({ distance: 1000, duration: pace, averageHR: 148 })),
    ...extra,
  });
  return id;
}

const test30 = (athleteId: string, date: string, distanceM: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: uid(), athlete_id: athleteId, test_date: date, protocol: '30min', duration_sec: 1800, distance_m: distanceM,
  excluded_reason: null, status: 'approved', ...extra,
});

describe('ensureActivityLoads', () => {
  it('prices every missing run once and stores it', async () => {
    const db = setup();
    db.tables.academy_tests.push(test30(db.athlete, '2026-09-01', 7143)); // 252 s/km
    const a = addRun(db, '2026-10-01');
    addRun(db, '2026-10-05');
    const first = await ensureActivityLoads(db.client, db.athlete, { today: TODAY });
    expect(first).toMatchObject({ wrote: 2, pending: 0, stored: true });
    const row = db.tables.activity_loads.find(r => r.activity_id === a)!;
    expect(row).toMatchObject({ athlete_id: db.athlete, activity_date: '2026-10-01', source: 'pace', threshold_sec: 252, basis_test_date: '2026-09-01', formula_version: LOAD_VERSION });
    expect(row.load).toBe(Math.round(100 * (8 * 330 / 3600) * (252 / 330) ** 2));

    const again = await ensureActivityLoads(db.client, db.athlete, { today: TODAY });
    expect(again).toMatchObject({ wrote: 0, rows: [] });
  });

  it('reads laps only for the activities it prices', async () => {
    const db = setup();
    addRun(db, '2026-10-01');
    await ensureActivityLoads(db.client, db.athlete, { today: TODAY });
    db.log.length = 0;
    addRun(db, '2026-10-06');
    await ensureActivityLoads(db.client, db.athlete, { today: TODAY });
    const heavy = db.log.filter(l => l.table === 'athlete_activities' && l.columns?.includes('laps'));
    expect(heavy).toHaveLength(1);
    expect(heavy[0].filters.join()).toContain('id=in.(');
  });

  it('re-prices only the runs a new test covers', async () => {
    const db = setup();
    db.tables.academy_tests.push(test30(db.athlete, '2026-07-01', 6897)); // 261
    const before = addRun(db, '2026-09-10');
    const after = addRun(db, '2026-10-01');
    await ensureActivityLoads(db.client, db.athlete, { today: TODAY });
    db.tables.academy_tests.push(test30(db.athlete, '2026-09-16', 7143)); // 252
    const r = await ensureActivityLoads(db.client, db.athlete, { today: TODAY });
    expect(r.rows.map(x => x.activityId)).toEqual([after]);
    expect(db.tables.activity_loads.find(x => x.activity_id === after)).toMatchObject({ threshold_sec: 252, basis_test_date: '2026-09-16' });
    expect(db.tables.activity_loads.find(x => x.activity_id === before)).toMatchObject({ threshold_sec: 261 });
  });

  it('a test corrected on the same day re-prices the runs it covers (round 2, issue 5)', async () => {
    const db = setup();
    const t = test30(db.athlete, '2026-08-12', 7000); // 257.1
    db.tables.academy_tests.push(t);
    const a = addRun(db, '2026-09-10');
    await ensureActivityLoads(db.client, db.athlete, { today: TODAY });
    const before = Number(db.tables.activity_loads.find(x => x.activity_id === a)!.threshold_sec);
    expect(before).toBe(257);
    // Staff re-save the same day at 7500 m: POST /api/academy/tests overwrites the row.
    t.distance_m = 7500; // 240
    const r = await ensureActivityLoads(db.client, db.athlete, { today: TODAY });
    expect(r.rows.map(x => x.activityId)).toEqual([a]);
    expect(db.tables.activity_loads.find(x => x.activity_id === a)).toMatchObject({ threshold_sec: 240, basis_test_date: '2026-08-12' });
    expect((await ensureActivityLoads(db.client, db.athlete, { today: TODAY })).rows).toEqual([]);
  });

  it('an HR-priced run becomes a pace run once a test covers it; an excluded test re-prices back', async () => {
    const db = setup();
    for (let d = 1; d <= 5; d += 1) db.tables.athlete_wellness.push({ athlete_id: db.athlete, date: `2026-09-2${d}`, resting_hr: 50 });
    addRun(db, '2026-08-01'); addRun(db, '2026-08-15');
    const a = addRun(db, '2026-09-28');
    await ensureActivityLoads(db.client, db.athlete, { today: TODAY });
    expect(db.tables.activity_loads.find(x => x.activity_id === a)!.source).toBe('hr');

    const t = test30(db.athlete, '2026-09-20', 7143);
    db.tables.academy_tests.push(t);
    await ensureActivityLoads(db.client, db.athlete, { today: TODAY });
    expect(db.tables.activity_loads.find(x => x.activity_id === a)!.source).toBe('pace');

    t.excluded_reason = 'רוח';
    await ensureActivityLoads(db.client, db.athlete, { today: TODAY });
    expect(db.tables.activity_loads.find(x => x.activity_id === a)).toMatchObject({ source: 'hr', basis_test_date: null });
  });

  it('a new trainee\'s first runs are HR-priced too: max HR is as of today, not as of each run', async () => {
    const db = setup();
    for (let d = 1; d <= 5; d += 1) db.tables.athlete_wellness.push({ athlete_id: db.athlete, date: `2026-10-0${d}`, resting_hr: 57 });
    const first = addRun(db, '2026-09-24', 5, 370);
    addRun(db, '2026-09-30', 5, 370); addRun(db, '2026-10-06', 5, 370);
    await ensureActivityLoads(db.client, db.athlete, { today: TODAY });
    expect(db.tables.activity_loads.find(x => x.activity_id === first)).toMatchObject({ source: 'hr' });
    expect(db.tables.activity_loads.every(x => x.load > 0)).toBe(true);
  });

  it('runs stored with no load before a max HR existed are priced again once a 3rd run brings one', async () => {
    const db = setup();
    for (let d = 1; d <= 5; d += 1) db.tables.athlete_wellness.push({ athlete_id: db.athlete, date: `2026-10-0${d}`, resting_hr: 57 });
    addRun(db, '2026-09-24', 5, 370); addRun(db, '2026-09-30', 5, 370);
    await ensureActivityLoads(db.client, db.athlete, { today: '2026-10-01' });
    expect(db.tables.activity_loads.map(x => x.source)).toEqual(['none', 'none']);
    addRun(db, '2026-10-06', 5, 370);
    const r = await ensureActivityLoads(db.client, db.athlete, { today: TODAY });
    expect(r.rows).toHaveLength(3);
    expect(db.tables.activity_loads.every(x => x.source === 'hr' && x.load > 0)).toBe(true);
    // Priced: nothing is stale any more, so the next read prices nothing.
    expect((await ensureActivityLoads(db.client, db.athlete, { today: TODAY })).rows).toHaveLength(0);
  });

  it('a none row is stale only when the HR basis now exists for it', () => {
    const none = { formula_version: LOAD_VERSION, basis_test_date: null, source: 'none' };
    expect(isStale(none, null)).toBe(false);
    expect(isStale(none, null, true)).toBe(true);
    expect(isStale({ ...none, source: 'hr' }, null, true)).toBe(false);
  });

  it('same basis date, different threshold is stale; the stored rounding is not (round 2, issue 5)', () => {
    const pace = { formula_version: LOAD_VERSION, basis_test_date: '2026-08-12', source: 'pace', threshold_sec: 257.1 };
    expect(isStale(pace, { date: '2026-08-12', thresholdSec: 240 })).toBe(true);
    // NUMERIC(6,1): 257.142857… is stored as 257.1, and comes back as a string.
    expect(isStale(pace, { date: '2026-08-12', thresholdSec: 1800 / 7 })).toBe(false);
    expect(isStale({ ...pace, threshold_sec: '257.1' }, { date: '2026-08-12', thresholdSec: 1800 / 7 })).toBe(false);
    // An HR row carries no threshold: the corrected distance does not touch its load.
    expect(isStale({ ...pace, source: 'hr', threshold_sec: null }, { date: '2026-08-12', thresholdSec: 240 })).toBe(false);
    // A bare date still compares the date only.
    expect(isStale(pace, '2026-08-12')).toBe(false);
  });

  it('a row from an older formula is stale', () => {
    expect(isStale({ formula_version: LOAD_VERSION - 1, basis_test_date: null, source: 'hr' }, null)).toBe(true);
    expect(isStale({ formula_version: LOAD_VERSION, basis_test_date: '2026-09-16', source: 'pace' }, '2026-09-16')).toBe(false);
    expect(isStale({ formula_version: LOAD_VERSION, basis_test_date: null, source: 'hr' }, '2026-09-16')).toBe(true);
    expect(isStale({ formula_version: LOAD_VERSION, basis_test_date: null, source: 'not_run' }, null)).toBe(false);
  });

  it('prices at most maxNew a call, oldest first, and says how many wait', async () => {
    const db = setup();
    const ids = [1, 2, 3, 4, 5].map(d => addRun(db, `2026-10-0${d}`));
    const r = await ensureActivityLoads(db.client, db.athlete, { today: TODAY, maxNew: 2 });
    expect(r.rows.map(x => x.activityId)).toEqual(ids.slice(0, 2));
    expect(r.pending).toBe(3);
  });

  it('stores bikes as not_run and unpriceable runs as none, so they are not re-read', async () => {
    const db = setup();
    addRun(db, '2026-10-01', 30, 120, { activity_type: 'cycling' });
    addRun(db, '2026-10-02', 5, 330, { average_hr: null, splits: null });
    await ensureActivityLoads(db.client, db.athlete, { today: TODAY });
    expect(db.tables.activity_loads.map(r => [r.source, r.load])).toEqual([['not_run', null], ['none', null]]);
    expect((await ensureActivityLoads(db.client, db.athlete, { today: TODAY })).rows).toEqual([]);
  });

  it('dates a 23:30 run on its own Israel day', async () => {
    const db = setup();
    addRun(db, '2026-10-12', 5, 330, { start_time: '2026-10-12T23:30:00' });
    await ensureActivityLoads(db.client, db.athlete, { today: TODAY });
    expect(db.tables.activity_loads[0].activity_date).toBe('2026-10-12');
  });

  it('with write: false (view-as) prices the same rows and stores nothing', async () => {
    const db = setup();
    addRun(db, '2026-10-01');
    const r = await ensureActivityLoads(db.client, db.athlete, { today: TODAY, write: false });
    expect(r.rows).toHaveLength(1);
    expect(r.wrote).toBe(0);
    expect(db.tables.activity_loads).toHaveLength(0);
    expect(db.log.some(l => l.op === 'upsert')).toBe(false);
  });
});

describe('before migration 142', () => {
  it('detects the missing table and computes in memory over the stored path\'s 400 days, writing nothing (issue 7)', async () => {
    const db = setup({ withTable: false });
    db.tables.academy_tests.push(test30(db.athlete, '2026-01-01', 7143));
    addRun(db, shiftDate(TODAY, -150));
    addRun(db, shiftDate(TODAY, -40));
    addRun(db, shiftDate(TODAY, -2));
    expect(await hasActivityLoadsTable(db.client)).toBe(false);
    const { rows, stored } = await loadDailyRows(db.client, [db.athlete], shiftDate(TODAY, -400), { today: TODAY });
    expect(stored).toBe(false);
    // The same window the stored path keeps: a 150-day-old run is in it, as it would be stored.
    expect(rows.map(r => r.date)).toEqual([shiftDate(TODAY, -150), shiftDate(TODAY, -40), shiftDate(TODAY, -2)]);
    expect(rows.every(r => r.source === 'pace' && r.load! > 0)).toBe(true);
    expect(db.log.some(l => l.op === 'upsert' || l.op === 'insert')).toBe(false);
    const heavy = db.log.find(l => l.table === 'athlete_activities' && l.columns?.includes('laps'));
    expect(heavy?.columns).not.toContain('stream');
  });

  it('athleteLoads gives the same numbers either way', async () => {
    const withTable = setup();
    const without = setup({ withTable: false });
    for (const db of [withTable, without]) {
      db.tables.academy_tests.push(test30(db.athlete, '2026-01-01', 7143));
      addRun(db, '2026-10-01'); addRun(db, '2026-10-04', 12, 300);
    }
    const a = await athleteLoads(withTable.client, withTable.athlete, { since: '2026-01-01', write: true, today: TODAY });
    const b = await athleteLoads(without.client, without.athlete, { since: '2026-01-01', write: true, today: TODAY });
    expect(a.stored).toBe(true);
    expect(b.stored).toBe(false);
    expect(a.rows.map(r => r.load)).toEqual(b.rows.map(r => r.load));
  });
});

describe('athleteLoads under view-as', () => {
  it('shows the priced rows without storing them', async () => {
    const db = setup();
    addRun(db, '2026-10-01');
    db.tables.academy_tests.push(test30(db.athlete, '2026-01-01', 7143));
    const r = await athleteLoads(db.client, db.athlete, { since: '2026-01-01', write: false, today: TODAY });
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].load).toBeGreaterThan(0);
    expect(db.tables.activity_loads).toHaveLength(0);
  });
});

describe('sweepActivityLoads', () => {
  it('skips without the table', async () => {
    const db = setup({ withTable: false });
    expect(await sweepActivityLoads(db.client, { athletes: [db.athlete], budgetMs: 1000 })).toMatchObject({ skipped: 'no_table', athletes: 0 });
  });

  it('prices every athlete within the budget, and stops when it runs out', async () => {
    const db = setup();
    addRun(db, shiftDate(israelDay(), -3));
    const other = uid();
    const r = await sweepActivityLoads(db.client, { athletes: [db.athlete, other], budgetMs: 10_000 });
    expect(r).toMatchObject({ athletes: 2, priced: 1, timedOut: false });

    let t = 0;
    const out = await sweepActivityLoads(db.client, { athletes: [db.athlete, other], budgetMs: 5, now: () => (t += 10) });
    expect(out).toMatchObject({ athletes: 0, timedOut: true });
  });
});

describe('a failed read stores nothing, and the run waits for the next good one', () => {
  let bad = '';
  const flaky = (db: ReturnType<typeof setup>) => failingReads(db.client as never, (table) => table === bad) as typeof db.client;
  const stored = (db: ReturnType<typeof setup>) => Object.fromEntries(db.tables.activity_loads.map((r) => [r.activity_id, r.source]));
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => { bad = ''; vi.restoreAllMocks(); });

  /** One run after the test, one before it (priced by heart rate), and one with neither. */
  function runner() {
    const db = setup();
    const day = (n: number) => shiftDate(israelDay(), -n);
    db.tables.academy_tests.push(test30(db.athlete, day(20), 7143));
    for (let i = 1; i <= 40; i += 1) db.tables.athlete_wellness.push({ athlete_id: db.athlete, date: day(i), resting_hr: 48 });
    const paced = addRun(db, day(5));
    const byHeart = addRun(db, day(30));
    addRun(db, day(31));
    const bare = addRun(db, day(32), 8, 330, { average_hr: null, max_hr: null, splits: null });
    return { db, paced, byHeart, bare };
  }
  const jobs = {
    screen: (db: ReturnType<typeof setup>) => athleteLoads(flaky(db), db.athlete, { since: shiftDate(israelDay(), -60), write: true }),
    sweep: (db: ReturnType<typeof setup>) => sweepActivityLoads(flaky(db), { athletes: [db.athlete], budgetMs: 60_000 }),
    reprice: (db: ReturnType<typeof setup>) => repriceAthlete(flaky(db) as never, db.athlete),
  };

  it.each(['screen', 'sweep', 'reprice'] as const)('%s, the tests: nothing is stored, it ends, and the next good read prices all', async (job) => {
    const { db, paced, byHeart, bare } = runner();
    bad = 'academy_tests';
    expect((await jobs[job](db)).pending).toBe(4);
    expect(stored(db)).toEqual({});
    bad = '';
    expect((await jobs[job](db)).pending).toBe(0);
    expect(stored(db)).toMatchObject({ [paced]: 'pace', [byHeart]: 'hr', [bare]: 'none' });
  });

  it.each(['screen', 'sweep', 'reprice'] as const)('%s, the mornings: the runs that need none are stored, the others wait', async (job) => {
    const { db, paced, byHeart, bare } = runner();
    bad = 'athlete_wellness';
    expect((await jobs[job](db)).pending).toBe(3);
    expect(stored(db)).toEqual({ [paced]: 'pace' });
    bad = '';
    expect((await jobs[job](db)).pending).toBe(0);
    expect(stored(db)).toMatchObject({ [paced]: 'pace', [byHeart]: 'hr', [bare]: 'none' });
  });

  it('a good stored load is not written over', async () => {
    const { db } = runner();
    await jobs.sweep(db);
    const before = structuredClone(db.tables.activity_loads);
    for (const table of ['academy_tests', 'athlete_wellness']) {
      bad = table;
      await jobs.sweep(db);
      expect(db.tables.activity_loads).toEqual(before);
    }
  });

  it('runs that wait do not hold back the ones that can be priced, however many they are', async () => {
    const db = setup();
    db.tables.academy_tests.push(test30(db.athlete, shiftDate(TODAY, -10), 7143));
    for (let d = 11; d <= 40; d += 1) addRun(db, shiftDate(TODAY, -d));
    const paced = addRun(db, shiftDate(TODAY, -5));
    bad = 'athlete_wellness';
    expect(await ensureActivityLoads(flaky(db), db.athlete, { today: TODAY, maxNew: 10 })).toMatchObject({ wrote: 1, pending: 30, unread: true });
    expect(stored(db)).toEqual({ [paced]: 'pace' });
  });

  it('the sweep goes on to the next runner after one whose tests were not read', async () => {
    const { db } = runner();
    const other = uid();
    const id = addRun(db, shiftDate(israelDay(), -3), 8, 330, { athlete_id: other });
    db.tables.academy_tests.push(test30(other, shiftDate(israelDay(), -20), 7143));
    const client = failingReads(db.client as never, (table, calls) => table === 'academy_tests' && calls.some(([m, a]) => m === 'in' && (a[1] as string[]).includes(db.athlete))) as typeof db.client;
    expect(await sweepActivityLoads(client, { athletes: [db.athlete, other], budgetMs: 60_000 })).toMatchObject({ athletes: 2, priced: 1 });
    expect(stored(db)).toEqual({ [id]: 'pace' });
  });

  it.each([['academy_tests', 'paced'], ['athlete_wellness', 'byHeart'], ['athlete_activities', 'byHeart']] as const)('one opened run, %s: shown, not stored', async (table, which) => {
    const r = runner();
    const act = r.db.tables.athlete_activities.find((a) => a.id === r[which]) as never;
    bad = table;
    await activityLoadBreakdown(flaky(r.db), r.db.athlete, act, { write: true });
    expect(stored(r.db)).toEqual({});
    bad = '';
    await activityLoadBreakdown(flaky(r.db), r.db.athlete, act, { write: true });
    expect(stored(r.db)).toEqual({ [r[which]]: which === 'paced' ? 'pace' : 'hr' });
  });

  it('no test and no mornings, both read: stored as before', async () => {
    const db = setup();
    const id = addRun(db, shiftDate(TODAY, -3));
    expect(await ensureActivityLoads(db.client, db.athlete, { today: TODAY })).toMatchObject({ wrote: 1, pending: 0 });
    expect(stored(db)).toEqual({ [id]: 'none' });
  });
});

describe('plannedLoads', () => {
  beforeEach(clearYouthCache);
  afterEach(clearYouthCache);

  it('a plan that was not read is said, an empty week is not', async () => {
    const db = setup();
    const unread = vi.fn();
    expect(await plannedLoads(db.client, db.athlete, ['2026-10-11'], 252, unread)).toEqual({ byWeek: {}, byDate: {} });
    expect(unread).not.toHaveBeenCalled();
    const client = failingReads(db.client as never, (table) => table === 'weekly_plans') as typeof db.client;
    expect(await plannedLoads(client, db.athlete, ['2026-10-11'], 252, unread)).toEqual({ byWeek: {}, byDate: {} });
    expect(unread).toHaveBeenCalled();
  });

  const packs = (db: ReturnType<typeof setup>, ...rows: Array<[string, string, string | null]>) =>
    db.tables.groups.push(...rows.map(([id, name, marathonGoal]) => ({ id, name, coach_id: COACH_ID, pace_profile: { marathonGoal } })));
  const week = (pace: number) => ({
    workouts: [{ dayOfWeek: 2, name: 'חזרות', steps: [{ order: 1, type: 'interval', durationType: 'distance', durationValue: 5000, targetType: 'pace', targetPaceMinPerKm: pace }] }],
  });

  it('prices the trainee\'s own week, never another trainee\'s, over the group plan', async () => {
    const db = setup();
    const stranger = uid();
    db.tables.weekly_plans.push(
      { id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-10-11', parsed_workouts: { group2: week(300) }, status: 'pushed', created_at: '2026-10-01' },
      { id: uid(), coach_id: COACH_ID, athlete_id: stranger, week_start_date: '2026-10-11', parsed_workouts: week(200), status: 'pushed', created_at: '2026-10-02' },
      { id: uid(), coach_id: COACH_ID, athlete_id: db.athlete, week_start_date: '2026-10-11', parsed_workouts: week(252), status: 'pushed', created_at: '2026-10-03' },
    );
    const r = await plannedLoads(db.client, db.athlete, ['2026-10-11'], 252);
    expect(Math.round(r.byWeek['2026-10-11'])).toBe(Math.round(100 * (5 * 252 / 3600)));
    expect(Object.keys(r.byDate)).toEqual(['2026-10-13']);
  });

  it('a race that staff wrote is priced on its day at its own paces, instead of the workout it replaced', async () => {
    const db = setup();
    const day = (dayOfWeek: number, metres: number) => ({ dayOfWeek, name: 'x', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: metres, targetType: 'pace', targetPaceMinPerKm: 252 }] });
    const row = (parsed_workouts: unknown, status: string) => ({ id: uid(), coach_id: COACH_ID, athlete_id: db.athlete, week_start_date: '2026-10-11', parsed_workouts, status, created_at: '2026-10-03' });
    db.tables.weekly_plans.push(row({ workouts: [day(2, 5000), day(5, 5000)] }, 'partial'));
    const before = await plannedLoads(db.client, db.athlete, ['2026-10-11'], 252);
    db.tables.weekly_plans.push(row({ manual: true, personalDays: [5], workouts: [day(3, 9000), day(5, 20000)] }, 'draft'));
    const after = await plannedLoads(db.client, db.athlete, ['2026-10-11'], 252);
    expect(Object.keys(after.byDate).sort()).toEqual(['2026-10-13', '2026-10-16']);
    expect(after.byDate['2026-10-13']).toBeCloseTo(before.byDate['2026-10-13']);
    expect(after.byDate['2026-10-16'] / before.byDate['2026-10-16']).toBeCloseTo(4);
  });

  it('falls back to the group plan restated to the trainee\'s paces, and is empty without a threshold', async () => {
    const db = setup();
    db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-10-11', parsed_workouts: { group2: week(300) }, status: 'pushed', created_at: '2026-10-01' });
    packs(db, ['a', 'A', 'SUB 2:30'], ['b', 'B', 'SUB 2:35'], ['c', 'C', 'SUB 2:45']);
    // The club's 5:00 is written for pack 2's reference (no pack = the middle one); at the trainee's
    // 4:12 it is 5:00 × 252 / ref — the session as the board draws it for them.
    const ref = laneReferences()[2];
    const mine = Math.round(300 * (252 / ref));
    const expected = 100 * ((5 * mine) / 3600) * (252 / mine) ** 2;
    expect(Math.round((await plannedLoads(db.client, db.athlete, ['2026-10-11'], 252)).byWeek['2026-10-11'])).toBe(Math.round(expected));
    expect(await plannedLoads(db.client, db.athlete, ['2026-10-11'], null)).toEqual({ byWeek: {}, byDate: {} });
  });

  it('an academy trainee with no pack, and a youth, have no load planned from the club\'s week; one of their own counts', async () => {
    for (const who of [{ is_academy: true, group_id: null }, { is_academy: false, group_id: 'b', is_youth: true }]) {
      clearYouthCache();
      const db = setup();
      Object.assign(db.tables.athletes[0], who);
      packs(db, ['a', 'A', 'SUB 2:30'], ['b', 'B', 'SUB 2:35'], ['c', 'C', 'SUB 2:45']);
      db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-10-11', parsed_workouts: { group2: week(300) }, status: 'pushed', created_at: '2026-10-01' });
      expect(await plannedLoads(db.client, db.athlete, ['2026-10-11'], 252)).toEqual({ byWeek: {}, byDate: {} });
      db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: db.athlete, week_start_date: '2026-10-11', parsed_workouts: week(252), status: 'pushed', created_at: '2026-10-03' });
      expect(Math.round((await plannedLoads(db.client, db.athlete, ['2026-10-11'], 252)).byWeek['2026-10-11'])).toBe(35);
    }
  });

  it("the packs of the club's week not read: said; packs that are not clear, and a week of one's own, are not that", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const db = setup();
    const unread = vi.fn();
    const down = failingReads(db.client as never, (table) => table === 'groups') as typeof db.client;
    db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-10-11', parsed_workouts: { group2: week(300) }, status: 'pushed', created_at: '2026-10-01' });
    expect(await plannedLoads(db.client, db.athlete, ['2026-10-11'], 252, unread)).toEqual({ byWeek: {}, byDate: {} });
    expect(unread).not.toHaveBeenCalled();
    expect(await plannedLoads(down, db.athlete, ['2026-10-11'], 252, unread)).toEqual({ byWeek: {}, byDate: {} });
    expect(unread).toHaveBeenCalledTimes(1);
    db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: db.athlete, week_start_date: '2026-10-11', parsed_workouts: week(252), status: 'pushed', created_at: '2026-10-03' });
    expect(Math.round((await plannedLoads(down, db.athlete, ['2026-10-11'], 252, unread)).byWeek['2026-10-11'])).toBe(35);
    expect(unread).toHaveBeenCalledTimes(1);
    vi.mocked(console.error).mockRestore();
  });

  it('the pack is told by its goal, not its name; packs that are not clear give no ⚡, and an own week keeps its own', async () => {
    const db = setup();
    db.tables.athletes[0].group_id = 'a';
    packs(db, ['a', 'Group 1', 'SUB 3:00'], ['b', 'Group 3', 'SUB 2:40'], ['c', 'Group 2', 'SUB 2:50']);
    db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-10-11', parsed_workouts: { group1: week(200), group2: week(210), group3: week(270) }, status: 'pushed', created_at: '2026-10-01' });
    const ask = async () => (await plannedLoads(db.client, db.athlete, ['2026-10-11'], 252)).byWeek['2026-10-11'];
    const mine = Math.round(270 * (252 / referenceFromGoal(3 * 3600)));
    expect(Math.round(await ask())).toBe(Math.round(100 * ((5 * mine) / 3600) * (252 / mine) ** 2));
    db.tables.groups[2].pace_profile = { marathonGoal: 'TBD' };
    expect(await ask()).toBeUndefined();
    db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: db.athlete, week_start_date: '2026-10-11', parsed_workouts: week(252), status: 'pushed', created_at: '2026-10-03' });
    expect(Math.round(await ask())).toBe(35);
  });

  it("an own week that was taken back is not planned load: the club's is, and none for a trainee with no pack; not read: an error", async () => {
    const db = setup();
    db.tables.athletes[0].group_id = 'b';
    packs(db, ['a', 'A', 'SUB 2:30'], ['b', 'B', 'SUB 2:35'], ['c', 'C', 'SUB 2:45']);
    const row = (id: string, athlete_id: string | null, status: string, plan: unknown) =>
      db.tables.weekly_plans.push({ id, coach_id: COACH_ID, athlete_id, week_start_date: '2026-10-11', parsed_workouts: plan, status, created_at: '2026-10-01' });
    let versionsDown = false;
    const client = { from: (t: string) => { if (t === 'weekly_plan_versions' && versionsDown) throw new Error('down'); return db.client.from(t); } } as unknown as typeof db.client;
    const ask = async () => (await plannedLoads(client, db.athlete, ['2026-10-11'], 252)).byWeek['2026-10-11'];
    row('club', null, 'pushed', { group2: week(300) });
    const club = await ask();
    row('own', db.athlete, 'draft', week(252));
    db.tables.weekly_plan_versions.push({ id: 'v', plan_id: 'own', state: 'unpublished', week_start: '2026-10-11', athlete_id: db.athlete, published_at: '2026-10-02T00:00:00Z', source: null });
    expect(club).toBeGreaterThan(0);
    expect(await ask()).toBe(club);
    Object.assign(db.tables.athletes[0], { group_id: null, is_academy: true });
    expect(await ask()).toBeUndefined();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    versionsDown = true;
    await expect(ask()).rejects.toMatchObject({ name: 'PlanNotRead' });
  });

  it('moved pack in the middle of the week: each day by the pack of that day, and no answer with the moves unread', async () => {
    const HISTORY = ['id', 'athlete_id', 'group_id', 'from_date', 'created_at'];
    let down = false;
    const db = createMemoryDb({ schema: { ...SCHEMA, athlete_pack_history: HISTORY }, fail: (q) => (down && q.table === 'athlete_pack_history' ? { code: '57014', message: 'timeout' } : null) });
    db.tables.groups.push(...[['a', 'SUB 2:30'], ['b', 'SUB 2:35'], ['c', 'SUB 2:45']].map(([id, marathonGoal]) => ({ id, name: id, coach_id: COACH_ID, pace_profile: { marathonGoal } })));
    const at = (metres: number) => ({ workouts: [1, 4].map((dayOfWeek) => ({ dayOfWeek, name: 'x', steps: [{ order: 1, type: 'interval', durationType: 'distance', durationValue: metres, targetType: 'pace', targetPaceMinPerKm: 240 }] })) });
    db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-10-11', parsed_workouts: { group1: at(9000), group2: at(6000), group3: at(3000) }, status: 'pushed', created_at: '2026-10-01' });
    db.tables.athletes.push({ id: 'in-a', group_id: 'a' }, { id: 'in-c', group_id: 'c' }, { id: 'moved', group_id: 'c' });
    // From a to c on Wednesday 14.10: Monday's was a's, Thursday's is c's.
    db.tables.athlete_pack_history.push(
      { id: 'h1', athlete_id: 'moved', group_id: 'a', from_date: '2000-01-01', created_at: '2026-10-14T08:00:00Z' },
      { id: 'h2', athlete_id: 'moved', group_id: 'c', from_date: '2026-10-14', created_at: '2026-10-14T08:00:00Z' },
    );
    const ask = (id: string) => plannedLoads(db.client, id, ['2026-10-11'], 252);
    const [a, c, moved] = [await ask('in-a'), await ask('in-c'), await ask('moved')];
    expect(a.byDate['2026-10-12']).toBeGreaterThan(c.byDate['2026-10-12'] * 2);
    expect(moved.byDate).toEqual({ '2026-10-12': a.byDate['2026-10-12'], '2026-10-15': c.byDate['2026-10-15'] });
    expect(moved.byWeek['2026-10-11']).toBeCloseTo(a.byDate['2026-10-12'] + c.byDate['2026-10-15'], 6);
    down = true;
    expect(await ask('moved')).toEqual({ byWeek: {}, byDate: {} });
  });
});

describe('rhrOn', () => {
  it('is the median of the 30 mornings up to the run, else of the newest stored ones', () => {
    const nights = [48, 50, 52, 46].map((v, i) => ({ date: `2026-10-0${i + 1}`, resting_hr: v }));
    expect(rhrOn(nights, '2026-10-05')).toBe(49);
    expect(rhrOn(nights, '2026-05-01')).toBe(49);
    expect(rhrOn([], '2026-05-01')).toBeNull();
  });
});

function israelDay() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

describe('a long history on its first open (issue 4)', () => {
  afterEach(() => vi.useRealTimers());

  it('athleteLoads prices round after round until nothing is pending, so the first number is the settled one', async () => {
    const db = setup();
    db.tables.academy_tests.push(test30(db.athlete, '2025-01-01', 7143));
    for (let d = 1; d <= 380; d += 1) addRun(db, shiftDate(TODAY, -d));
    const r = await athleteLoads(db.client, db.athlete, { since: shiftDate(TODAY, -400), write: true, today: TODAY });
    expect(r.pending).toBe(0);
    expect(r.rows).toHaveLength(380);
    expect(db.tables.activity_loads).toHaveLength(380);
  });

  it('under view-as one round is priced and the rest stays pending (the screen says it is computing)', async () => {
    const db = setup();
    db.tables.academy_tests.push(test30(db.athlete, '2025-01-01', 7143));
    for (let d = 1; d <= 380; d += 1) addRun(db, shiftDate(TODAY, -d));
    const r = await athleteLoads(db.client, db.athlete, { since: shiftDate(TODAY, -400), write: false, today: TODAY });
    expect(r.pending).toBe(80);
  });

  it('the nightly sweep settles a heavy history in one run instead of stopping at one call', async () => {
    const db = setup();
    db.tables.academy_tests.push(test30(db.athlete, '2025-01-01', 7143));
    for (let d = 1; d <= 380; d += 1) addRun(db, shiftDate(TODAY, -d));
    // The sweep has no `today` of its own: it reads the clock, so the clock is pinned to the
    // day the runs were seeded against (otherwise the oldest runs fall out of the window).
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${TODAY}T09:00:00Z`));
    const r = await sweepActivityLoads(db.client, { athletes: [db.athlete], budgetMs: 60_000 });
    expect(r).toMatchObject({ athletes: 1, priced: 380, pending: 0, timedOut: false });
  });

  it('on the real calendar day the sweep window ends exactly BACKFILL_DAYS back', async () => {
    const day = '2026-11-17';
    vi.useFakeTimers({ toFake: ['Date'] });
    // 23:30 UTC is already the next morning in Jerusalem: the window follows the Israeli day.
    vi.setSystemTime(new Date(`${shiftDate(day, -1)}T23:30:00Z`));
    const db = setup();
    db.tables.academy_tests.push(test30(db.athlete, '2025-01-01', 7143));
    addRun(db, day);
    addRun(db, shiftDate(day, -BACKFILL_DAYS));
    addRun(db, shiftDate(day, -BACKFILL_DAYS - 1));
    const r = await sweepActivityLoads(db.client, { athletes: [db.athlete], budgetMs: 60_000 });
    expect(r).toMatchObject({ athletes: 1, priced: 2, pending: 0, timedOut: false });
  });
});
