import { beforeEach, describe, expect, it } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { laneReferences } from '@/lib/academy/senior-pick';
import { DISPLAY_REFERENCE } from '@/lib/academy/plan-basis';
import {
  allAcademyTraineeIds, loadClubWeek, loadLaneReferences, loadPlanBasis, loadSeniorSeed, loadThresholds, loadThresholdSources,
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
  groups: ['id', 'coach_id', 'name'],
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'created_at'],
  athletes: ['id', 'coach_id', 'name', 'is_academy', 'status', 'approved', 'academy_band_id', 'garmin_auth', 'group_id'],
  academy_bands: ['id', 'band_number', 'pace_profile'],
};
let mem: ReturnType<typeof createMemoryDb>;
const db = () => mem.client;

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
    mem.tables.weekly_plans.push({ id: 'own', coach_id: COACH_ID, athlete_id: T1, week_start_date: WEEK, parsed_workouts: { workouts: [] }, created_at: '2026-12-02T00:00:00Z' });
    expect(await loadPlanBasis(db(), T1, WEEK, 280)).toEqual({ fromClub: false, referenceSec: 280, drawAtSec: 280, scale: 1 });
  });

  it("loadPlanBasis: no own plan → the club's week at their lane's reference, restated to them", async () => {
    mem.tables.groups.push({ id: 'g2', coach_id: COACH_ID, name: 'Group 2' });
    mem.tables.athletes.push({ id: T1, coach_id: COACH_ID, name: 'a', group_id: 'g2' });
    mem.tables.weekly_plans.push({ id: 'club', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK,
      parsed_workouts: { group1: { workouts: [] }, group2: { workouts: [] } }, created_at: '2026-12-02T00:00:00Z' });
    const ref2 = laneReferences([{ name: 'Group 2', lane: 2 }])[2];
    const basis = await loadPlanBasis(db(), T1, WEEK, 270);
    expect(basis).toEqual({ fromClub: true, referenceSec: ref2, drawAtSec: 270, scale: 270 / ref2 });
    // No threshold: drawn at the lane's own reference.
    expect((await loadPlanBasis(db(), T1, WEEK, null)).scale).toBe(1);
  });
});

describe('the senior seed', () => {
  it("seniorSeedWorkouts restates the lane's paces to the trainee's threshold", () => {
    const refs = { 1: 300, 2: 320, 3: 340 } as const;
    const club = { group1: { workouts: [paced(0, 'g1 day', 300)] }, group2: { workouts: [paced(1, 'g2 day', 320), { name: 'no day', steps: [] }] } };
    const out = seniorSeedWorkouts(club, 'Group 2', { ...refs }, 288);
    expect(out.map((w) => w.name)).toEqual(['g2 day']); // the lane's variant, days only
    expect(out[0].steps[0]).toMatchObject({ targetPaceMinPerKm: 288, targetPaceMaxPerKm: Math.round(330 * 288 / 320) });
    // A unified week is lane 1's reference whatever the group.
    const unified = seniorSeedWorkouts({ workouts: [paced(2, 'all', 300)] }, 'Group 3', { ...refs }, 270);
    expect(unified[0].steps[0].targetPaceMinPerKm).toBe(270);
    // No group, no threshold: lane 1, unchanged.
    expect(seniorSeedWorkouts(club, null, { ...refs }, null)[0]).toMatchObject({ name: 'g1 day', steps: club.group1.workouts[0].steps });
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

  it('allAcademyTraineeIds before the approved column: everyone active', async () => {
    mem = createMemoryDb({ schema: { ...SCHEMA, athletes: SCHEMA.athletes.filter((c) => c !== 'approved') } });
    mem.tables.athletes.push({ id: T1, coach_id: COACH_ID, is_academy: true, status: null }, { id: T2, coach_id: COACH_ID, is_academy: true, status: 'inactive' });
    expect(await allAcademyTraineeIds(db())).toEqual([T1]);
  });
});
