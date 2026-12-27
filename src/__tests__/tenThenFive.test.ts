import { beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { COACH_ID } from '@/lib/constants';
import { dominantBlock, gradePlanBlocks, traceFromLaps, traceFromStream, type BlockReport } from '@/lib/academy/execution';
import { flattenPlannedSteps } from '@/lib/academy/segments';
import { streamKmSplits } from '@/lib/activities/stream-view';
import type { ActivityStream } from '@/lib/garmin/streams';
import { mainPartsOf } from '@/lib/plan-execution/main-parts';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * Board Tmy34lgfy: a main part of 10 km, 5 km more after it, then a cool-down. Is the second part found and graded, where
 * it was run, and do its kilometres say what the run page counts? The run is invented.
 */
vi.hoisted(() => { process.env.TZ = 'UTC'; });
vi.setConfig({ testTimeout: 60_000 });
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
let series: ActivityStream;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await o<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: ME, role: 'runner', roles: ['runner'], isStaff: false, isSuperUser: false } }), mayActFor: () => true }));
vi.mock('@/lib/garmin/stream-store', async (o) => ({ ...(await o<object>()), loadActivityStream: async () => ({ series, laps: [] }) }));

const ME = uid(), RUN = uid(), PLAN = uid(), SUNDAY = '2026-12-20', TOL = 5;
type Leg = [meters: number, secPerKm: number];
const step = (type: string, value: number, pace?: number, time = false) => ({ type, durationType: time ? 'time' : 'distance', durationValue: value, ...(pace ? { targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace + 10 } : { targetType: 'no_target' }) });
const kms = (...paces: number[]): Leg[] => paces.map((p) => [1000, p]);

/** 4:20-4:30 asked: eight of the ten in range, four of them only by the 5 seconds that are allowed beside it. */
const TEN = [265, 273, 265, 290, 273, 265, 290, 273, 265, 273];
/** 4:00-4:10 asked: two of the five. */
const FIVE = [245, 245, 275, 275, 275];
const BREAKS: Record<string, { asked: ReturnType<typeof step>[]; ran: Leg[]; at: number }> = {
  'no break': { asked: [], ran: [], at: 12_000 },
  'a rest of 90 seconds': { asked: [step('rest', 90, undefined, true)], ran: [[0, 90]], at: 12_000 },
  'a jog of 3 minutes': { asked: [step('recovery', 180, undefined, true)], ran: [[450, 400]], at: 12_450 },
  'a jog of 1 km': { asked: [step('recovery', 1000)], ran: [[1000, 400]], at: 13_000 },
};
const workout = (asked: ReturnType<typeof step>[]) => ({ dayOfWeek: 0, name: 'אימון', steps: [step('warmup', 2000, 330), step('active', 10_000, 260), ...asked, step('active', 5000, 240), step('cooldown', 2000, 330)].map((s, i) => ({ order: i + 1, ...s })) as WorkoutStep[] }) as ParsedWorkout;

/** A point every 10 m; a leg of 0 m is standing. */
function stream(legs: Leg[]): ActivityStream {
  const d = [0], t = [0];
  for (const [m, sec] of legs) {
    if (!m) { d.push(d[d.length - 1]); t.push(t[t.length - 1] + sec); }
    for (let i = 0; i < m / 10; i++) { d.push(d[d.length - 1] + 10); t.push(t[t.length - 1] + sec / 100); }
  }
  return { d, t } as ActivityStream;
}
const ranWith = (ran: Leg[], cooldownM = 2000) => stream([...kms(335, 335), ...kms(...TEN), ...ran, ...kms(...FIVE), [cooldownM, 335]]);
const grade = (asked: ReturnType<typeof step>[], s: ActivityStream, sayPlaced = true) => gradePlanBlocks(flattenPlannedSteps(workout(asked)), traceFromStream(s), TOL, sayPlaced);
const part = (r: BlockReport, km: number) => r.blocks.find((b) => b.plannedLengthM === km * 1000 && b.type === 'active')!;
/** The run page's own count: kilometres of the part in its range, or up to the server's tolerance beside it. */
const inRange = (paces: number[], b: { plannedPaceMin: number; plannedPaceMax: number }) => paces.filter((p) => p >= b.plannedPaceMin - TOL && p <= b.plannedPaceMax + TOL).length;

describe.each(Object.entries(BREAKS))('10 km, %s, 5 km and a cool-down, run as planned', (_name, { asked, ran, at }) => {
  const report = grade(asked, ranWith(ran));
  const ten = part(report, 10), five = part(report, 5);

  it('both parts are found where they were run, and graded', () => {
    expect([ten.window!.startM, ten.window!.endM]).toEqual([2000, 12_000]);
    // To two points of the trace: the pace is a whole second, and a window a step earlier has the same one.
    expect(Math.abs(five.window!.startM - at)).toBeLessThanOrEqual(20);
    expect(five.window!.endM - five.window!.startM).toBe(5000);
    expect([ten.actualPace, ten.status]).toEqual([273, 'on_target']);
    expect([five.actualPace, five.status]).toEqual([263, 'slower']);
    expect(five.truncated).toBe(false);
  });
  it('their kilometres: 8 of 10 (so two are out), and 2 of 5', () => {
    expect([inRange(TEN, ten), inRange(FIVE, five)]).toEqual([8, 2]);
    // The number the ticket saw: the same ten without the seconds that are allowed.
    expect(TEN.filter((p) => p >= ten.plannedPaceMin && p <= ten.plannedPaceMax)).toHaveLength(4);
  });
  it('the score of today is about the 10 alone; the rule that waits for its first day counts both', () => {
    expect(dominantBlock(report)).toBe(ten);
    expect(mainPartsOf(null, report)!.map((p) => [p.lengthM, p.actual])).toEqual([[10_000, 273], [5000, 263]]);
  });
  it('the 5 km stand where the search has to stop, and the answer says that this is their place', () => {
    expect(five.placed).toBe(true);
  });
  it('nothing else changes when that is said', () => {
    const plain = grade(asked, ranWith(ran), false);
    expect(plain.blocks.some((b) => 'placed' in b)).toBe(false);
    expect({ ...report, blocks: report.blocks.map(({ placed: _p, ...b }) => b) }).toEqual(plain);
  });
});

it('the rest is inside a kilometre of the page: that kilometre says how long, and no other does', () => {
  const km = streamKmSplits(ranWith([[0, 90]]));
  expect(km[12]).toMatchObject({ km: 13, pace: 335, stopSec: 90 });
  expect(km.filter((k) => 'stopSec' in k)).toHaveLength(1);
  expect(streamKmSplits(ranWith([[450, 400]])).some((k) => 'stopSec' in k)).toBe(false);
});

describe('which standing is the rest before a part', () => {
  /** 3 km at 4:00, a point a second and more; `at` metres into the second km something happens. */
  const stopAt = (at: number, points: Array<[sec: number, meters: number]>) => {
    const d = [0], t = [0];
    const go = (sec: number, m: number) => { t.push(t[t.length - 1] + sec); d.push(d[d.length - 1] + m); };
    while (d[d.length - 1] < 1000 + at) go(1, 4);
    for (const [sec, m] of points) go(sec, m);
    while (d[d.length - 1] < 3000) go(1, 4);
    return streamKmSplits({ d, t } as ActivityStream).map((k) => k.stopSec);
  };
  const stand = (sec: number) => Array.from({ length: sec }, (): [number, number] => [1, 0]);

  it('a red light at 700 m is not: the kilometre keeps its bar', () => {
    expect(stopAt(700, stand(12))).toEqual([undefined, undefined, undefined]);
    expect(stopAt(100, stand(90))).toEqual([undefined, undefined, undefined]);
  });
  it('at the start of the kilometre it is, with the watch running or paused', () => {
    expect(stopAt(0, stand(90))).toEqual([undefined, 90, undefined]);
    expect(stopAt(40, stand(90))).toEqual([undefined, 90, undefined]);
    expect(stopAt(0, [[90, 0]])).toEqual([undefined, 90, undefined]);
  });
  it('a rest at the start and a red light later: only the rest', () => {
    expect(stopAt(0, [...stand(60), ...Array.from({ length: 150 }, (): [number, number] => [1, 4]), ...stand(20)])).toEqual([undefined, 60, undefined]);
  });
  it('a long gap in the GPS that covered ground is not standing, however little', () => {
    expect(stopAt(0, [[60, 240]])).toEqual([undefined, undefined, undefined]);
    expect(stopAt(0, [[60, 20]])).toEqual([undefined, undefined, undefined]);
  });
});

it('a cool-down cut short pushes the 5 km early: their place is not vouched for', () => {
  const five = part(grade(BREAKS['a jog of 1 km'].asked, ranWith([[1000, 400]], 1500)), 5);
  expect(five.window!.startM).toBe(12_500);
  expect(five.placed).toBeUndefined();
});

it('from laps of a km the second part is graded too', () => {
  const laps = [335, 335, ...TEN, ...FIVE, 335, 335].map((sec) => ({ distance: 1000, duration: sec, averagePace: sec }));
  const r = gradePlanBlocks(flattenPlannedSteps(workout([])), traceFromLaps(laps), TOL, true);
  expect([part(r, 10).window!.startM, part(r, 5).window!.startM, part(r, 5).status]).toEqual([2000, 12_000, 'slower']);
});

describe('GET /api/academy/segments', () => {
  beforeEach(() => {
    db = createMemoryDb({ schema: SCHEMA });
    const { asked, ran } = BREAKS['a rest of 90 seconds'];
    series = ranWith(ran);
    const pack = uid();
    db.tables.groups.push({ id: pack, name: 'Group 1', coach_id: COACH_ID });
    db.tables.athletes.push({ id: ME, coach_id: COACH_ID, name: 'R', group_id: pack, status: 'active', approved: true, is_academy: true, created_at: '2025-01-01T00:00:00Z' });
    const parsed = normalizeParsedWorkouts({ workouts: [{ ...workout(asked), description: '', distanceMinKm: 19, expectedDistanceM: 19_000 }] }) as unknown as { workouts: Array<{ workoutKey: string }> };
    db.tables.weekly_plans.push({ id: PLAN, coach_id: COACH_ID, athlete_id: null, week_start_date: SUNDAY, status: 'pushed', created_at: `${SUNDAY}T01:00:00Z`, parsed_workouts: parsed });
    const laps = [335, 335, ...TEN, ...FIVE, 335, 335].map((sec) => ({ distance: 1000, duration: sec, averagePace: sec }));
    const duration = laps.reduce((t, l) => t + l.duration, 0);
    db.tables.athlete_activities.push({ id: RUN, athlete_id: ME, start_time: `${SUNDAY}T06:00:00Z`, distance: 19_000, duration, moving_duration: duration, average_pace: Math.round(duration / 19), activity_type: 'running', source: 'garmin', garmin_activity_id: 1, laps });
    db.tables.activity_plan_matches.push({ id: uid(), activity_id: RUN, athlete_id: ME, weekly_plan_id: PLAN, workout_key: parsed.workouts[0].workoutKey, group_number: 1, match_method: 'date', score: 90 });
  });
  it('the run page is told of both parts, and that the 5 km are in their place', async () => {
    const { GET } = await import('@/app/api/academy/segments/route');
    const body = await (await GET(new Request(`http://x/api/academy/segments?verdict=1&bands=1&athleteId=${ME}&date=${SUNDAY}&activityId=${RUN}`) as never)).json();
    const blocks = (body.blocks as BlockReport).blocks.filter((b) => b.type === 'active');
    expect(blocks.map((b) => [b.plannedLengthM, b.window!.startM, b.placed])).toEqual([[10_000, 2000, true], [5000, 12_000, true]]);
    expect(body.continuous).toBe(false);
    expect(body.verdict.paceScope).toMatchObject({ fromM: 2000, toM: 12_000, source: 'stream' });
    expect(body.verdict.mainParts).toBeUndefined();
  });
});
