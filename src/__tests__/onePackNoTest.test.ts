// A trainee with no test sees the club's week at their own pack's paces, the ones their watch gets, also when the week
// is kept as one list for all packs (it was pack 1's). With a test nothing changes: pack 1's, restated to them.
// The real readers on a memory database. Synthetic people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import type { ParsedWorkout } from '@/lib/ai/types';
import { dayCards } from '@/lib/academy/day-cards';
import { packCopies, packWeekForWatch } from '@/lib/plans/pack-copies';
import { paceGroupKeyFor } from '@/lib/plans/pace-group';
import { createMemoryDb, type QueryLog } from './helpers/memory-db';

let db: ReturnType<typeof createMemoryDb>;
let fails: (q: QueryLog) => boolean = () => false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ tolerances: { distancePct: 0.1, durationPct: 0.1, paceSec: 5, hrBpm: 5 } }) }));
vi.mock('@/lib/pace-band/server', () => ({ paceBandTolerancesFor: async (_db: unknown, t: unknown) => () => t }));
const { computeAcademyWeekAdherence } = await import('@/lib/academy/report');
const { loadPlanBasis, loadSeniorSeed, loadShownPacks } = await import('@/lib/academy/book-server');

const ME = '11111111-1111-4111-8111-111111111111', WEEK = '2026-12-13', TUE = '2026-12-15';
const step = (o: object = {}) => ({ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'pace', targetPaceMinPerKm: 240, targetPaceMaxPerKm: 240, ...o });
const PER_PACK = { workouts: [{ dayOfWeek: 2, name: 'מועדון', steps: [step({ group2Pace: { min: 250, max: 250 }, group3Pace: { min: 270, max: 270 } })] }] };
const ONE_PACE = { workouts: [{ dayOfWeek: 2, name: 'מועדון', steps: [step()] }] };
const club = (parsed_workouts: object) => db.tables.weekly_plans.push({ id: 'club', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, parsed_workouts, status: 'pushed', created_at: '2026-12-10T00:00:00Z' });
const me = (group_id: string | null) => db.tables.athletes.push({ id: ME, coach_id: COACH_ID, name: 'Noa', is_academy: true, group_id, approved: true, status: 'active', is_test_account: false });
const tested = () => db.tables.academy_tests.push({ id: 't', athlete_id: ME, test_date: '2026-11-01', protocol: '30min', duration_sec: 1800, distance_m: 6000, excluded_reason: null, status: 'approved' });

const row = async () => (await computeAcademyWeekAdherence({ weekStart: WEEK, onlyAthleteId: ME, keepDetail: true })).athletes[0]!.week.workouts[0]!;
const boardPace = async () => (await row()).detail!.workout.steps[0]!.targetPaceMinPerKm;
const watchPace = (parsed: object, groupId: string | null) =>
  packWeekForWatch(packCopies(parsed)!, paceGroupKeyFor(db.tables.groups.map((g) => ({ id: g.id, marathonGoal: g.pace_profile.marathonGoal })), groupId))[0]!.steps[0]!.targetPaceMinPerKm;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  fails = () => false;
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'coach_id', 'name', 'is_academy', 'group_id', 'approved', 'status', 'is_test_account'],
      groups: ['id', 'name', 'coach_id', 'pace_profile'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
      academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'excluded_reason', 'status'],
      athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'moving_duration', 'average_pace', 'activity_type', 'source', 'laps', 'average_hr'],
      activity_plan_matches: ['id', 'athlete_id', 'weekly_plan_id', 'workout_key', 'activity_id'],
    },
    fail: (q) => (fails(q) ? { code: '57014', message: 'timeout' } : null),
  });
  db.tables.groups.push(...['SUB 2:30', 'SUB 2:35', 'SUB 2:45'].map((marathonGoal, i) => ({ id: `g${i + 1}`, name: `Group ${i + 1}`, coach_id: COACH_ID, pace_profile: { marathonGoal } })));
});

describe('one list with a pace for each pack, no test', () => {
  it.each([['g1', 240], ['g2', 250], ['g3', 270]] as const)('pack %s: the board has the pace of the watch, %i', async (group, pace) => {
    me(group); club(PER_PACK);
    expect(await boardPace()).toBe(pace);
    expect(watchPace(PER_PACK, group)).toBe(pace);
    const packs = await loadShownPacks(db.client as never);
    const basis = await loadPlanBasis(db.client as never, ME, WEEK, null);
    expect([basis.scale, basis.referenceSec]).toEqual([1, packs.refs![packs.versionOf(group)]]);
    expect((await loadSeniorSeed(db.client as never, ME, WEEK, null))[0]!.steps[0]!.targetPaceMinPerKm).toBe(pace);
  });

  it('the home card is as long as their own pace makes it', async () => {
    me('g3'); club(PER_PACK);
    const card = (packs: Awaited<ReturnType<typeof loadShownPacks>>, parsed: object) => dayCards({
      dates: [TUE], athleteId: ME, groupId: 'g3', planRows: [{ week_start_date: WEEK, athlete_id: null, parsed_workouts: parsed }], packs, tests: [], onWatch: new Set(), doneOn: () => false,
    }).cards[TUE];
    const packs = await loadShownPacks(db.client as never);
    const mine: { workouts: ParsedWorkout[] } = { workouts: [{ dayOfWeek: 2, name: 'מועדון', steps: [step({ targetPaceMinPerKm: 270, targetPaceMaxPerKm: 270 })] }] as never };
    // The same week written in three versions has always been read this way.
    expect(card(packs, PER_PACK)).toEqual(card(packs, { group1: mine, group2: mine, group3: mine }));
  });
});

it('one pace for everybody: everybody\'s', async () => {
  me('g3'); club(ONE_PACE);
  expect(await boardPace()).toBe(240);
});

it('with a test: the list as it is, restated from pack 1', async () => {
  me('g3'); tested(); club(PER_PACK);
  expect(await boardPace()).toBe(240);
  const packs = await loadShownPacks(db.client as never);
  expect(await loadPlanBasis(db.client as never, ME, WEEK, 300)).toMatchObject({ referenceSec: packs.refs![1], scale: 300 / packs.refs![1] });
});

it('a week their coach wrote is theirs as written', async () => {
  me('g3'); club(PER_PACK);
  db.tables.weekly_plans.push({ id: 'own', coach_id: COACH_ID, athlete_id: ME, week_start_date: WEEK, parsed_workouts: PER_PACK, status: 'pushed', created_at: '2026-12-11T00:00:00Z' });
  expect(await boardPace()).toBe(240);
});

it("the tests cannot be read: an error, not pack 1's paces", async () => {
  me('g3'); club(PER_PACK);
  fails = (q) => q.table === 'academy_tests';
  await expect(boardPace()).rejects.toMatchObject({ code: '57014' });
});
