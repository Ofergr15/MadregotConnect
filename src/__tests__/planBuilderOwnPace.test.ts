// B-03: the week editor starts a trainee from the club's week at their own pace and in their pack's version, as their
// board and "the whole week from the club" have it. It was pack 1's paces, and a publish sends what is there as written.
// The real readers on a memory database. Synthetic people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid, type QueryLog } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { referenceFromGoal } from '@/lib/academy/senior-pick';

let db: ReturnType<typeof createMemoryDb>;
let fails: (q: QueryLog) => boolean = () => false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => undefined }));
const S = await import('@/lib/plan-builder/server');
const { loadPlanBasis } = await import('@/lib/academy/book-server');

const W = '2026-12-27', NEXT = '2027-01-03', T = 't1';
const paced = (sec: number, metres: number, o: object = {}) => ({ order: 1, type: 'active', durationType: 'distance', durationValue: metres, targetType: 'pace', targetPaceMinPerKm: sec, targetPaceMaxPerKm: sec, ...o });
const week = (step: object, o: object = {}) => ({ workouts: [{ dayOfWeek: 2, name: 'אימון קבוצה', steps: [step], ...o }] });
/** One list with every pack's pace, as the builder publishes it. */
const FLAT = week(paced(240, 5000, { group2Pace: { min: 250, max: 250 }, group3Pace: { min: 270, max: 270 }, notes: '4:00 (4:10) ((4:30))' }), { optional: true });
/** Three written versions, each its own distance. */
const THREE = { group1: week(paced(240, 5000)), group2: week(paced(250, 6000)), group3: week(paced(270, 7000)) };
const ref = (h: number, m: number) => referenceFromGoal((h * 60 + m) * 60);

/** The middle of the step's paces, give or take rounding: one pace becomes a narrow band around it, as everywhere in the academy. */
const near = (step: { targetPaceMinPerKm?: number; targetPaceMaxPerKm?: number }, want: number) =>
  expect(Math.abs(((step.targetPaceMinPerKm ?? 0) + (step.targetPaceMaxPerKm ?? 0)) / 2 - want)).toBeLessThanOrEqual(2);

const publish = (body: object, week_start = W) => db.tables.weekly_plan_versions.push({ id: uid(), week_start, athlete_id: null, plan_id: null, version: 1, body, state: 'published', source: null, created_at: '2026-12-20' });
const start = async () => (await S.weekState(db.client as never, W, 'coach', T)).draft?.body.workouts[0];

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  fails = () => false;
  db = createMemoryDb({
    schema: {
      weekly_plan_versions: ['id', 'week_start', 'athlete_id', 'plan_id', 'version', 'body', 'source', 'state', 'publish_at', 'publish_opts', 'published_at', 'published_by', 'created_by', 'created_at'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
      plan_edit_locks: ['week_start', 'athlete_id', 'editor_id', 'editor_name', 'heartbeat_at'],
      plan_push_status: ['athlete_id', 'version_id', 'state', 'error_code', 'error', 'attempts', 'retry_at', 'updated_at'],
      athletes: ['id', 'name', 'coach_id', 'status', 'garmin_auth', 'has_garmin', 'is_academy', 'is_youth', 'group_id', 'academy_band_id', 'is_test_account'],
      groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
      academy_bands: ['id', 'band_number', 'pace_profile', 'active'],
      academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'excluded_reason', 'status'],
      academy_coach_decisions: ['athlete_id', 'coach_id', 'kind', 'action', 'basis_test_date', 'week_start', 'changes', 'evidence', 'reason', 'created_at'],
    },
    fail: (q) => (fails(q) ? { code: '57014', message: 'canceling statement due to statement timeout' } : null),
  });
  for (const [i, goal] of ['SUB 2:30', 'SUB 2:35', 'SUB 2:45'].entries()) db.tables.groups.push({ id: `g${i + 1}`, coach_id: COACH_ID, name: `קבוצה ${i + 1}`, pace_profile: { marathonGoal: goal }, created_at: `2026-01-0${i + 1}` });
  db.tables.academy_bands.push({ id: 'b', band_number: 7, pace_profile: { thresholdPaceSec: 300 }, active: true });
  db.tables.athletes.push({ id: T, name: 'T', coach_id: COACH_ID, status: 'active', garmin_auth: {}, is_academy: true, is_youth: false, group_id: 'g3', academy_band_id: 'b', is_test_account: false });
});

describe('the week editor of a trainee with no week of their own', () => {
  it("one list for all packs: at the trainee's pace, with no other pace left in the note", async () => {
    publish(FLAT);
    const w = (await start())!;
    near(w.steps[0], (240 * 300) / ref(2, 30));
    expect(w.steps[0].notes ?? '').not.toMatch(/4:00|4:10|4:30/);
    expect(w.steps[0].group2Pace).toBeUndefined();
    expect(w.optional).toBe(true);
  });

  it('a version per pack: their pack\'s session, at the pace their board draws it by', async () => {
    publish(THREE);
    db.tables.weekly_plans.push({ id: 'club', coach_id: COACH_ID, athlete_id: null, week_start_date: W, parsed_workouts: THREE, status: 'pushed', created_at: '2026-12-20' });
    const step = (await start())!.steps[0];
    const board = await loadPlanBasis(db.client as never, T, W, 300);
    expect(step.durationValue).toBe(7000);
    near(step, 270 * board.scale);
  });

  it('a trainee in a group that is none of the three: the middle version, priced as the middle version', async () => {
    db.tables.groups.push({ id: 'other', coach_id: 'another-coach', name: 'אחרת', pace_profile: null, created_at: '2026-02-01' });
    db.tables.athletes[0]!.group_id = 'other';
    publish(THREE);
    const step = (await start())!.steps[0];
    expect(step.durationValue).toBe(6000);
    near(step, (250 * 300) / ref(2, 35));
  });

  it('no test and no pace of their group: their pack\'s own paces, not pack 1\'s', async () => {
    db.tables.athletes[0]!.academy_band_id = null;
    publish(FLAT);
    expect((await start())!.steps[0]).toMatchObject({ targetPaceMinPerKm: 270, notes: '4:30' });
  });

  it('packs that are not clear: the session, with no paces', async () => {
    db.tables.groups.pop();
    publish(FLAT);
    const step = (await start())!.steps[0];
    expect(step.durationValue).toBe(5000);
    expect(step.targetPaceMinPerKm).toBeUndefined();
  });

  it('"copy last week" with only the club\'s to copy: the same', async () => {
    publish(FLAT);
    const saved = await S.copyLastWeek(db.client as never, NEXT, 'coach', T);
    near(saved!.body.workouts[0].steps[0], (240 * 300) / ref(2, 30));
    expect(saved).toMatchObject({ athlete_id: T, week_start: NEXT });
  });

  describe('"copy last week" and a pace update that counts from the week it goes into', () => {
    const decided = (tempo: number, week_start: string, created_at: string) => ({ athlete_id: T, coach_id: 'coach', kind: 'pace', action: 'apply', basis_test_date: '2026-12-01', week_start, changes: { tempo, easy: tempo }, evidence: null, reason: null, created_at });
    beforeEach(() => {
      // 6 km in half an hour: 5:00.
      db.tables.academy_tests.push({ id: 'x', athlete_id: T, test_date: '2026-12-01', protocol: '30min', duration_sec: 1800, distance_m: 6000, excluded_reason: null, status: 'approved' });
      db.tables.academy_coach_decisions.push(decided(6, W, '2026-12-20T08:00:00Z'), decided(-10, NEXT, '2026-12-28T08:00:00Z'));
    });
    const own = (...workouts: object[]) => db.tables.weekly_plan_versions.push({ id: uid(), week_start: W, athlete_id: T, plan_id: null, version: 1, body: { workouts }, state: 'published', source: null, created_at: '2026-12-20' });
    const copied = async () => (await S.copyLastWeek(db.client as never, NEXT, 'coach', T))!.body.workouts;

    it('their own week: the update in the paces comes off and that week\'s goes on, once; a pace with none is as it was', async () => {
      // 5:00 with the first 6 in it, and a pace somebody typed.
      own({ dayOfWeek: 2, name: 'a', paceAdjust: { tempo: 6, easy: 6 }, steps: [paced(306, 5000, { targetZone: 'threshold' })] }, { dayOfWeek: 4, name: 'b', steps: [paced(306, 5000)] });
      const [a, b] = await copied();
      expect([a.steps[0].targetPaceMinPerKm, a.paceAdjust]).toEqual([296, { tempo: -4, easy: -4 }]);
      expect([b.steps[0].targetPaceMinPerKm, b.paceAdjust]).toEqual([306, undefined]);
    });

    it('an update that was not read: an error, and nothing is saved', async () => {
      own({ dayOfWeek: 2, name: 'a', paceAdjust: { tempo: 6 }, steps: [paced(306, 5000)] });
      fails = (q) => q.table === 'academy_coach_decisions';
      await expect(copied()).rejects.toBeTruthy();
      expect(db.tables.weekly_plan_versions).toHaveLength(1);
    });

    it('from the club\'s week: that week\'s update too, and the club\'s own copy is as it was', async () => {
      publish(FLAT);
      const at = (240 * 300) / ref(2, 30), [w] = await copied();
      near(w.steps[0], at - 4);
      expect(w.paceAdjust).toEqual({ tempo: -4, easy: -4 });
      expect((await S.copyLastWeek(db.client as never, NEXT, 'coach'))!.body.workouts[0].steps[0].targetPaceMinPerKm).toBe(240);
    });
  });

  it.each(['groups', 'academy_tests', 'academy_coach_decisions'])('%s cannot be read: an error, and nothing is saved', async (table) => {
    publish(FLAT);
    fails = (q) => q.table === table;
    await expect(start()).rejects.toBeTruthy();
    await expect(S.copyLastWeek(db.client as never, NEXT, 'coach', T)).rejects.toBeTruthy();
    expect(db.tables.weekly_plan_versions).toHaveLength(1);
  });

  it("the club's own editor is as before: every pack's pace", async () => {
    publish(FLAT);
    expect((await S.weekState(db.client as never, W, 'coach')).published!.body.workouts[0].steps[0]).toMatchObject({ targetPaceMinPerKm: 240, group3Pace: { min: 270, max: 270 } });
  });
});
