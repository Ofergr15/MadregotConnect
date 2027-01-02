import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { laneReferences, referenceFromGoal } from '@/lib/academy/senior-pick';
import { PaceGroupsUnclearError } from '@/lib/plans/pace-group';
import { failingReads } from './helpers/failing-reads';
import { DISPLAY_REFERENCE } from '@/lib/academy/plan-basis';
import {
  allAcademyTraineeIds, loadClubWeek, loadClubPacks, loadLaneReferences, loadPackReferences, loadPlanBasis, loadSeniorSeed, loadThresholds, loadThresholdSources,
  loadTrainees, loadTraineeWeeks, seniorSeedWorkouts,
} from '@/lib/academy/book-server';

/**
 * lib/academy/book-server — the reads the workout book v3 routes share. Against the
 * in-memory PostgREST stand-in; the "before migration N" shapes are modelled by leaving
 * a column out of the schema. Every read degrades, none throws.
 */

const TEST_COLS = ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'excluded_reason', 'status'];
const SCHEMA = {
  academy_tests: TEST_COLS,
  groups: ['id', 'coach_id', 'name', 'pace_profile'],
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
  athletes: ['id', 'coach_id', 'name', 'is_academy', 'status', 'approved', 'academy_band_id', 'garmin_auth', 'group_id', 'is_test_account'],
  academy_bands: ['id', 'band_number', 'pace_profile'],
};
let mem: ReturnType<typeof createMemoryDb>;
const db = () => mem.client;

/** The same database, where one read (a table and its columns) times out. */
const failing = (table: string, columns: string) => ({
  from: (t: string) => {
    const real = (mem.client as any).from(t);
    if (t !== table) return real;
    const select = real.select.bind(real);
    real.select = (c: string, ...rest: unknown[]) => {
      if (c !== columns) return select(c, ...rest);
      const q: any = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok) };
      for (const m of ['eq', 'not', 'in', 'order', 'range', 'maybeSingle']) q[m] = () => q;
      return q;
    };
    return real;
  },
}) as unknown as typeof mem.client;

const T1 = uid(), T2 = uid(), T3 = uid();
const WEEK = '2026-12-13';
const test = (athlete_id: string, test_date: string, over: Record<string, unknown> = {}) => ({
  id: uid(), athlete_id, test_date, protocol: '30min', duration_sec: 1800, distance_m: 6000, excluded_reason: null, status: 'approved', ...over,
});
const paced = (dayOfWeek: number, name: string, sec: number) => ({
  dayOfWeek, name, steps: [{ type: 'active', durationType: 'distance', durationValue: 5000, targetPaceMinPerKm: sec, targetPaceMaxPerKm: sec + 10 }],
});

beforeEach(() => {
  mem = createMemoryDb({ schema: SCHEMA });
});

describe('thresholds', () => {
  it('the newest approved 30-minute test, rounded; null without one', async () => {
    mem.tables.academy_tests.push(
      test(T1, '2026-10-01', { distance_m: 6000 }), // 300 s/km
      test(T1, '2026-11-01', { distance_m: 7000 }), // 257.14 → 257
      test(T1, '2026-12-01', { distance_m: 8000, status: 'pending' }), // not approved
      test(T1, '2026-12-02', { distance_m: 9000, excluded_reason: 'gps' }), // excluded
      test(T1, '2026-12-03', { protocol: '2000m', duration_sec: 420, distance_m: 2000 }), // not a pricing protocol
    );
    expect(await loadThresholdSources(db(), [T1, T2])).toEqual({ [T1]: { sec: 257, source: 'test' }, [T2]: null });
    expect(await loadThresholds(db(), [T1, T2])).toEqual({ [T1]: 257, [T2]: null });
  });

  it("the coach's baseline only when there is no test", async () => {
    mem.tables.academy_tests.push(
      test(T1, '2026-11-01', { protocol: 'coach_baseline', distance_m: 5000 }),
      test(T2, '2026-11-01', { protocol: 'coach_baseline', distance_m: 5000 }),
      test(T2, '2026-09-01', { distance_m: 6000 }),
    );
    expect(await loadThresholdSources(db(), [T1, T2])).toEqual({ [T1]: { sec: 360, source: 'coach' }, [T2]: { sec: 300, source: 'test' } });
  });

  it('before migration 108 (no status column) the older shape is read', async () => {
    mem = createMemoryDb({ schema: { ...SCHEMA, academy_tests: TEST_COLS.filter((c) => c !== 'status') } });
    const { status: _s, ...row } = test(T1, '2026-11-01');
    mem.tables.academy_tests.push(row);
    expect(await loadThresholds(db(), [T1])).toEqual({ [T1]: 300 });
  });

  it('a missing table, a zero-length test, or no ids: nulls, no throw', async () => {
    expect(await loadThresholds(db(), [])).toEqual({});
    mem.tables.academy_tests.push(test(T1, '2026-11-01', { distance_m: 0 }));
    expect(await loadThresholds(db(), [T1])).toEqual({ [T1]: null });
    const { academy_tests: _t, ...rest } = SCHEMA;
    mem = createMemoryDb({ schema: rest });
    expect(await loadThresholds(db(), [T1])).toEqual({ [T1]: null });
  });
});

describe('the club week and the lanes', () => {
  it("loadLaneReferences: the coach's groups' goals over the defaults", async () => {
    mem.tables.groups.push({ id: 'g2', coach_id: COACH_ID, name: 'Group 2 - SUB 2:35' }, { id: 'gx', coach_id: 'other', name: 'Group 3 - SUB 2:00' });
    const refs = await loadLaneReferences(db());
    const expected = laneReferences([{ name: 'Group 2 - SUB 2:35', lane: 2 }]);
    expect(refs).toEqual(expected);
    expect(refs[3]).toBe(laneReferences([])[3]); // the other coach's group is not read
  });

  describe('loadPackReferences: the packs by marathon goal, as the club week numbers them', () => {
    const pack = (id: string, name: string, marathonGoal: string | null, coach_id: string = COACH_ID) =>
      mem.tables.groups.push({ id, coach_id, name, pace_profile: marathonGoal === null ? null : { marathonGoal } });
    const ref = (h: number, m: number) => referenceFromGoal(h * 3600 + m * 60);

    it('the goal decides, not the name and not the order of the list', async () => {
      pack('a', 'Group 1 - SUB 2:30', 'SUB 3:00');
      pack('b', 'Group 3', 'SUB 2:40');
      pack('c', 'Group 2 - SUB 2:35', 'SUB 2:50');
      pack('x', 'Group 1', 'SUB 2:10', 'other');
      expect(await loadPackReferences(db())).toEqual({ 1: ref(2, 40), 2: ref(2, 50), 3: ref(3, 0) });
    });

    it('the review group has a goal and still takes no pack', async () => {
      pack('demo', 'Group 1', 'SUB 2:20');
      pack('a', 'A', 'SUB 2:30'); pack('b', 'B', 'SUB 2:35'); pack('c', 'C', 'SUB 2:45');
      mem.tables.athletes.push(
        { id: T1, coach_id: COACH_ID, group_id: 'demo', status: 'active', is_test_account: true },
        { id: T2, coach_id: COACH_ID, group_id: 'a', status: 'active', is_test_account: false },
      );
      expect(await loadPackReferences(db())).toEqual({ 1: ref(2, 30), 2: ref(2, 35), 3: ref(2, 45) });
    });

    it('two packs, a fifth, a goal that is missing, twice the same or no marathon time: null', async () => {
      pack('a', 'Group 1 - SUB 2:30', 'SUB 2:30'); pack('b', 'Group 2 - SUB 2:35', 'SUB 2:35');
      expect(await loadPackReferences(db())).toBeNull();
      for (const goal of [null, '', 'TBD', 'SUB 2:35', '0:45']) {
        pack('c', 'Group 3 - SUB 2:45', goal);
        expect(await loadPackReferences(db()), String(goal)).toBeNull();
        mem.tables.groups.pop();
      }
      pack('c', 'Group 3', 'SUB 2:45');
      expect(await loadPackReferences(db())).not.toBeNull();
      const three = await loadPackReferences(db());
      pack('d', 'Group 4', 'SUB 3:15');
      expect(await loadPackReferences(db())).toEqual(three); // the one fourth pack changes nobody's numbers
      pack('e', 'Group 5', 'SUB 3:30');
      expect(await loadPackReferences(db())).toBeNull();
    });

    it('a failed read throws', async () => {
      const { groups: _g, ...rest } = SCHEMA;
      mem = createMemoryDb({ schema: rest });
      await expect(loadPackReferences(db())).rejects.toBeTruthy();
    });

    // Two packs and a review group with a goal of its own: exactly the three clear goals the rule looks for.
    it.each(['id, is_test_account', 'id, group_id, status'])('the review group could not be read (%s): throws, it is never a pack', async (columns) => {
      pack('demo', 'Group 1', 'SUB 2:20'); pack('b', 'B', 'SUB 2:35'); pack('c', 'C', 'SUB 2:45');
      mem.tables.athletes.push({ id: T1, coach_id: COACH_ID, group_id: 'demo', status: 'active', is_test_account: true });
      expect(await loadPackReferences(db())).toBeNull();
      await expect(loadPackReferences(failing('athletes', columns))).rejects.toMatchObject({ code: '57014' });
    });

    it('laneOf: the group by its goal; null for no group, the review group and an unknown one', async () => {
      pack('a', 'Group 1', 'SUB 3:00'); pack('b', 'Group 3', 'SUB 2:40'); pack('c', 'Group 2', 'SUB 2:50'); pack('demo', 'Group 1', 'SUB 2:20');
      mem.tables.athletes.push({ id: T1, coach_id: COACH_ID, group_id: 'demo', status: 'active', is_test_account: true });
      const packs = (await loadClubPacks(db()))!;
      expect(['a', 'b', 'c', 'demo', 'x', null].map((id) => packs.laneOf(id))).toEqual([3, 1, 2, null, null, null]);
    });
  });

  it("loadClubWeek: the newest shared plan for the week; null when none or on error", async () => {
    mem.tables.weekly_plans.push(
      { id: 'p1', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, parsed_workouts: { v: 1 }, created_at: '2026-12-01T00:00:00Z' },
      { id: 'p2', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, parsed_workouts: { v: 2 }, created_at: '2026-12-02T00:00:00Z' },
      { id: 'p3', coach_id: COACH_ID, athlete_id: T1, week_start_date: WEEK, parsed_workouts: { v: 'own' }, created_at: '2026-12-03T00:00:00Z' },
    );
    expect(await loadClubWeek(db(), WEEK)).toEqual({ v: 2 });
    expect(await loadClubWeek(db(), '2026-12-20')).toBeNull();
    const { weekly_plans: _w, ...rest } = SCHEMA;
    mem = createMemoryDb({ schema: rest });
    expect(await loadClubWeek(db(), WEEK)).toBeNull();
  });
});

describe('trainee weeks', () => {
  it('the newest own row per trainee; empty for one without', async () => {
    mem.tables.weekly_plans.push(
      { id: 'old', coach_id: COACH_ID, athlete_id: T1, week_start_date: WEEK, parsed_workouts: { workouts: [paced(1, 'old', 300)] }, created_at: '2026-12-01T00:00:00Z' },
      { id: 'new', coach_id: COACH_ID, athlete_id: T1, week_start_date: WEEK, parsed_workouts: { workouts: [paced(2, 'new', 300)] }, created_at: '2026-12-02T00:00:00Z' },
      { id: 'bad', coach_id: COACH_ID, athlete_id: T2, week_start_date: WEEK, parsed_workouts: { workouts: 'nope' }, created_at: '2026-12-02T00:00:00Z' },
    );
    const out = await loadTraineeWeeks(db(), [T1, T2, T3], WEEK);
    expect(out[T1].planId).toBe('new');
    expect(out[T1].workouts.map((w) => w.name)).toEqual(['new']);
    expect(out[T2]).toEqual({ planId: 'bad', workouts: [] });
    expect(out[T3]).toEqual({ planId: null, workouts: [] });
    expect(await loadTraineeWeeks(db(), [], WEEK)).toEqual({});
  });

  it('loadPlanBasis: an own plan is as stored (scale 1, at their threshold)', async () => {
    mem.tables.weekly_plans.push({ id: 'own', coach_id: COACH_ID, athlete_id: T1, week_start_date: WEEK, status: 'pushed', parsed_workouts: { workouts: [] }, created_at: '2026-12-02T00:00:00Z' });
    expect(await loadPlanBasis(db(), T1, WEEK, 280)).toEqual({ fromClub: false, referenceSec: 280, drawAtSec: 280, scale: 1 });
  });

  describe('loadPlanBasis: no own plan → the club\'s week, by the packs\' goals', () => {
    const pack = (id: string, name: string, marathonGoal: string | null) => mem.tables.groups.push({ id, coach_id: COACH_ID, name, pace_profile: { marathonGoal } });
    const ref = (h: number, m: number) => referenceFromGoal(h * 3600 + m * 60);
    const member = (group_id: string | null) => mem.tables.athletes.push({ id: T1, coach_id: COACH_ID, name: 'a', group_id });
    const club = (parsed_workouts: unknown) => mem.tables.weekly_plans.push({ id: 'club', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'pushed', parsed_workouts, created_at: '2026-12-02T00:00:00Z' });
    const PACKS = { group1: { workouts: [] }, group2: { workouts: [] }, group3: { workouts: [] } };

    it("their pack's reference, restated to them; the name of the pack is not asked", async () => {
      pack('a', 'Group 1', 'SUB 3:00'); pack('b', 'Group 3', 'SUB 2:40'); pack('c', 'Group 2', 'SUB 2:50');
      member('a');
      club(PACKS);
      expect(await loadPlanBasis(db(), T1, WEEK, 270)).toEqual({ fromClub: true, referenceSec: ref(3, 0), drawAtSec: 270, scale: 270 / ref(3, 0) });
      // No threshold: drawn at the pack's own reference.
      expect((await loadPlanBasis(db(), T1, WEEK, null)).scale).toBe(1);
      // One version for all of them is pack 1's.
      mem.tables.weekly_plans.length = 0;
      club({ workouts: [] });
      expect((await loadPlanBasis(db(), T1, WEEK, 270)).referenceSec).toBe(ref(2, 40));
    });

    it('no pack: the middle one, whose version the graded week is', async () => {
      pack('a', 'A', 'SUB 2:30'); pack('b', 'B', 'SUB 2:35'); pack('c', 'C', 'SUB 2:45');
      member(null);
      club(PACKS);
      expect((await loadPlanBasis(db(), T1, WEEK, 270)).referenceSec).toBe(ref(2, 35));
    });

    it('moved to another pack later: the pack of that week, as the graded week', async () => {
      mem = createMemoryDb({ schema: { ...SCHEMA, athlete_pack_history: ['athlete_id', 'group_id', 'from_date', 'created_at'] } });
      pack('a', 'A', 'SUB 2:30'); pack('b', 'B', 'SUB 2:35'); pack('c', 'C', 'SUB 2:45');
      member('a');
      club(PACKS);
      mem.tables.athlete_pack_history.push({ athlete_id: T1, group_id: 'c', from_date: '2000-01-01' }, { athlete_id: T1, group_id: 'a', from_date: '2026-12-15' });
      expect((await loadPlanBasis(db(), T1, WEEK, 270)).referenceSec).toBe(ref(2, 45));
    });

    it('packs that are not clear, or not read: no scale and packsUnclear; an own week is never that', async () => {
      const none = { fromClub: true, referenceSec: 270, drawAtSec: 270, scale: 1, packsUnclear: true };
      pack('a', 'Group 1 - SUB 2:30', 'SUB 2:30'); pack('b', 'Group 2 - SUB 2:35', 'TBD'); pack('c', 'Group 3 - SUB 2:45', 'SUB 2:45');
      member('a');
      club(PACKS);
      expect(await loadPlanBasis(db(), T1, WEEK, 270)).toEqual(none);
      mem.tables.groups[1].pace_profile = { marathonGoal: 'SUB 2:35' };
      expect(await loadPlanBasis(db(), T1, WEEK, 270)).not.toHaveProperty('packsUnclear');
      vi.spyOn(console, 'error').mockImplementation(() => {});
      expect(await loadPlanBasis(failing('groups', 'id, pace_profile'), T1, WEEK, 270)).toEqual(none);
      expect(await loadPlanBasis(failing('athletes', 'group_id'), T1, WEEK, 270)).toEqual(none);
      mem.tables.weekly_plans.push({ id: 'own', coach_id: COACH_ID, athlete_id: T1, week_start_date: WEEK, status: 'pushed', parsed_workouts: { workouts: [] }, created_at: '2026-12-03T00:00:00Z' });
      expect(await loadPlanBasis(failing('groups', 'id, pace_profile'), T1, WEEK, 280)).toEqual({ fromClub: false, referenceSec: 280, drawAtSec: 280, scale: 1 });
    });
  });
});

describe('the senior seed', () => {
  it("seniorSeedWorkouts restates the lane's paces to the trainee's threshold", () => {
    const refs = { 1: 300, 2: 320, 3: 340 } as const;
    const club = { group1: { workouts: [paced(0, 'g1 day', 300)] }, group2: { workouts: [paced(1, 'g2 day', 320), { name: 'no day', steps: [] }] } };
    const out = seniorSeedWorkouts(club, 2, { ...refs }, 288);
    expect(out.map((w) => w.name)).toEqual(['g2 day']); // the lane's variant, days only
    expect(out[0].steps[0]).toMatchObject({ targetPaceMinPerKm: 288, targetPaceMaxPerKm: Math.round(330 * 288 / 320) });
    // A unified week is lane 1's reference whatever the group.
    const unified = seniorSeedWorkouts({ workouts: [paced(2, 'all', 300)] }, 3, { ...refs }, 270);
    expect(unified[0].steps[0].targetPaceMinPerKm).toBe(270);
    // No group, no threshold: the middle pack's, unchanged.
    expect(seniorSeedWorkouts(club, null, { ...refs }, null)[0]).toMatchObject({ name: 'g2 day', steps: club.group2.workouts[0].steps });
  });

  it('loadSeniorSeed: empty with no club week; else the restated week', async () => {
    mem.tables.athletes.push({ id: T1, coach_id: COACH_ID, name: 'a', group_id: null });
    expect(await loadSeniorSeed(db(), T1, WEEK, 280)).toEqual([]);
    mem.tables.weekly_plans.push({ id: 'club', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK,
      parsed_workouts: { workouts: [paced(3, 'Wed', DISPLAY_REFERENCE)] }, created_at: '2026-12-02T00:00:00Z' });
    const ref1 = laneReferences([])[1];
    const seed = await loadSeniorSeed(db(), T1, WEEK, ref1);
    expect(seed.map((w) => w.name)).toEqual(['Wed']);
    expect(seed[0].steps[0].targetPaceMinPerKm).toBe(DISPLAY_REFERENCE);
  });
});

describe('the senior seed goes by the packs\u2019 goals', () => {
  const goals = (a: string, b: string, c: string | null) => mem.tables.groups.push(
    { id: 'g-a', coach_id: COACH_ID, name: 'Group 1 - SUB 2:30', pace_profile: { marathonGoal: a } },
    { id: 'g-b', coach_id: COACH_ID, name: 'Group 2 - SUB 2:35', pace_profile: { marathonGoal: b } },
    ...(c ? [{ id: 'g-c', coach_id: COACH_ID, name: 'Group 3 - SUB 2:45', pace_profile: { marathonGoal: c } }] : []),
  );
  const week = () => mem.tables.weekly_plans.push({ id: 'club', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-02T00:00:00Z',
    parsed_workouts: { group1: { workouts: [paced(1, 'v1', 200)] }, group2: { workouts: [paced(1, 'v2', 210)] }, group3: { workouts: [paced(1, 'v3', 220)] } } });
  const strict = { orThrow: true, clearPacks: true };

  it('name and goal disagree: the version and the reference of the goal\u2019s place', async () => {
    goals('SUB 3:00', 'SUB 2:40', 'SUB 2:50'); week();
    mem.tables.athletes.push({ id: T1, coach_id: COACH_ID, name: 'a', group_id: 'g-a' });
    const ref = referenceFromGoal(3 * 3600);
    for (const opts of [strict, {}]) {
      const seed = await loadSeniorSeed(db(), T1, WEEK, 270, opts);
      expect(seed.map((w) => w.name)).toEqual(['v3']);
      expect(seed[0].steps[0].targetPaceMinPerKm).toBe(Math.round((220 * 270) / ref));
    }
  });

  it('a trainee in no pack follows the middle pack, by goal, as the screens do', async () => {
    goals('SUB 3:00', 'SUB 2:40', 'SUB 2:50'); week();
    mem.tables.athletes.push({ id: T1, coach_id: COACH_ID, name: 'a', group_id: null }, { id: T2, coach_id: COACH_ID, name: 'b', group_id: 'not-a-pack' });
    const ref = referenceFromGoal(2 * 3600 + 50 * 60);
    for (const id of [T1, T2]) {
      const seed = await loadSeniorSeed(db(), id, WEEK, 270, strict);
      expect(seed.map((w) => w.name)).toEqual(['v2']);
      expect(seed[0].steps[0].targetPaceMinPerKm).toBe(Math.round((210 * 270) / ref));
      const shown = await loadPlanBasis(db(), id, WEEK, 270);
      expect([shown.referenceSec, shown.scale]).toEqual([ref, 270 / ref]);
      // No test: the same version, as stored.
      expect((await loadSeniorSeed(db(), id, WEEK, null, strict))[0]).toMatchObject({ name: 'v2', steps: [{ targetPaceMinPerKm: 210 }] });
    }
  });

  it('only the middle pack\u2019s version has paces: no pack still asks which packs they are', async () => {
    goals('SUB 2:30', 'SUB 2:35', null);
    mem.tables.weekly_plans.push({ id: 'club', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-02T00:00:00Z',
      parsed_workouts: { group1: { workouts: [{ dayOfWeek: 1, name: 'v1', steps: [] }] }, group2: { workouts: [paced(1, 'v2', 210)] } } });
    mem.tables.athletes.push({ id: T1, coach_id: COACH_ID, name: 'a', group_id: null });
    await expect(loadSeniorSeed(db(), T1, WEEK, 270, strict)).rejects.toBeInstanceOf(PaceGroupsUnclearError);
  });

  it('packs unclear: the send throws, another reader goes by name as before, and no club week asks nothing', async () => {
    goals('SUB 2:30', 'SUB 2:35', null);
    mem.tables.athletes.push({ id: T1, coach_id: COACH_ID, name: 'a', group_id: 'g-b' });
    expect(await loadSeniorSeed(db(), T1, WEEK, 270, strict)).toEqual([]);
    week();
    await expect(loadSeniorSeed(db(), T1, WEEK, 270, strict)).rejects.toBeInstanceOf(PaceGroupsUnclearError);
    expect((await loadSeniorSeed(db(), T1, WEEK, 270, { orThrow: true })).map((w) => w.name)).toEqual(['v2']);
  });

  it('the review group could not be read: the send throws', async () => {
    goals('SUB 2:30', 'SUB 2:35', 'SUB 2:45'); week();
    mem.tables.athletes.push({ id: T1, coach_id: COACH_ID, name: 'a', group_id: 'g-b' });
    await expect(loadSeniorSeed(failing('athletes', 'id, is_test_account'), T1, WEEK, 270, strict)).rejects.toMatchObject({ code: '57014' });
  });
});

describe('the roster', () => {
  it('loadTrainees: name, band number and threshold, watch, active', async () => {
    mem.tables.academy_bands.push({ id: 'b1', band_number: 4, pace_profile: { thresholdPaceSec: 271.6 } }, { id: 'b2', band_number: 2, pace_profile: null });
    mem.tables.athletes.push(
      { id: T1, coach_id: COACH_ID, name: 'א', is_academy: true, status: 'active', academy_band_id: 'b1', garmin_auth: { t: 1 } },
      { id: T2, coach_id: COACH_ID, name: null, is_academy: false, status: 'inactive', academy_band_id: 'b2', garmin_auth: null },
      { id: T3, coach_id: COACH_ID, name: 'ג', is_academy: true, status: null, academy_band_id: null, garmin_auth: null },
    );
    const out = await loadTrainees(db(), [T1, T2, T3]);
    expect(out).toEqual([
      { id: T1, name: 'א', isAcademy: true, active: true, bandNumber: 4, bandThresholdSec: 272, hasGarmin: true },
      { id: T2, name: '', isAcademy: false, active: false, bandNumber: 2, bandThresholdSec: null, hasGarmin: false },
      { id: T3, name: 'ג', isAcademy: true, active: true, bandNumber: null, bandThresholdSec: null, hasGarmin: false },
    ]);
    expect(await loadTrainees(db(), [])).toEqual([]);
  });

  it('allAcademyTraineeIds: active, approved academy trainees of the club', async () => {
    mem.tables.athletes.push(
      { id: T1, coach_id: COACH_ID, is_academy: true, status: 'active', approved: true },
      { id: T2, coach_id: COACH_ID, is_academy: true, status: 'active', approved: false }, // waiting for the manager
      { id: T3, coach_id: COACH_ID, is_academy: true, status: 'inactive', approved: true },
      { id: uid(), coach_id: COACH_ID, is_academy: false, status: 'active', approved: true },
      { id: uid(), coach_id: 'other', is_academy: true, status: 'active', approved: true },
    );
    expect(await allAcademyTraineeIds(db())).toEqual([T1]);
  });

  it('allAcademyTraineeIds not read: an error, not an academy with nobody in it', async () => {
    await expect(allAcademyTraineeIds(failingReads(db(), (t) => t === 'athletes') as never)).rejects.toMatchObject({ code: '57014' });
  });

  it('allAcademyTraineeIds before the approved column: everyone active', async () => {
    mem = createMemoryDb({ schema: { ...SCHEMA, athletes: SCHEMA.athletes.filter((c) => c !== 'approved') } });
    mem.tables.athletes.push({ id: T1, coach_id: COACH_ID, is_academy: true, status: null }, { id: T2, coach_id: COACH_ID, is_academy: true, status: 'inactive' });
    expect(await allAcademyTraineeIds(db())).toEqual([T1]);
  });
});
