import { describe, expect, it } from 'vitest';
import { assessWorkout, buildPlannedWorkout, DEFAULT_TOLERANCES, plannedMidpointMetres } from '@/lib/academy/adherence';
import { boardRow, offLineOf, plannedKmEnds, plannedRangeFields, writtenRange } from '@/lib/academy/board';
import { complianceOf } from '@/lib/academy/compliance';
import { buildWorkoutSheet } from '@/lib/academy/workout-sheet';
import { workoutDone } from '@/lib/academy/workout-extras';
import { plannedEndsMetres } from '@/lib/academy/planned-ends';
import { gridCells } from '@/lib/coach/team-grid';
import { rowStatus } from '@/lib/academy/trainee-home';
import { weekKm } from '@/lib/coach/week-km';
import type { WorkoutAdherenceRow } from '@/lib/academy/report';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';

/**
 * Item 134: a day the coach wrote as a range is met anywhere inside it, short below its low
 * end and over above its top, with only the 3% a GPS is off by (lib/plans/plan-range). A single number, and a range which is
 * only our estimate from time and pace, are judged as before. Through the real engine
 * (buildPlannedWorkout → assessWorkout → the board), so the two halves can't drift apart.
 */
const DAY = '2026-12-20', TODAY = '2026-12-24';
const step = (o: Partial<WorkoutStep>): WorkoutStep => ({ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target', ...o });
const km = (min: number | undefined, max?: number, steps = [step({})]) => ({ dayOfWeek: 0, name: 'קלה', distanceMinKm: min, distanceMaxKm: max, steps }) as ParsedWorkout;
const time = (min: number, max?: number, extra: Partial<ParsedWorkout> = {}, more: WorkoutStep[] = []) => ({
  dayOfWeek: 0, name: 'קלה', ...extra,
  steps: [step({ durationType: 'time', durationValue: min * 60, ...(max ? { durationMaxValue: max * 60 } : {}), targetType: 'pace', targetPaceMinPerKm: 300, targetPaceMaxPerKm: 300 }), ...more],
}) as ParsedWorkout;
const graded = (w: ParsedWorkout, m: number | null, sec = 3000) => assessWorkout(buildPlannedWorkout(w, DAY),
  m == null ? null : { id: 'a', date: DAY, distance: m, duration: sec, movingDuration: sec, averagePace: 300, activityType: 'running' }) as WorkoutAdherenceRow;
const board = (w: ParsedWorkout, m: number | null, sec?: number) => boardRow(graded(w, m, sec), TODAY);
const look = (r: ReturnType<typeof board>) => [r.compliance.color, r.compliance.caret];

describe('8–13 km, written by the coach', () => {
  const W = km(8, 13);
  it.each([
    [8000, 'green', null], [10_100, 'green', null], [13_000, 'green', null],
    [7770, 'green', null], [13_380, 'green', null], // the 3%
    [7750, 'yellow', 'down'], [7000, 'yellow', 'down'], [4000, 'yellow', 'down'], [3900, 'orange', 'down'],
    [13_400, 'yellow', 'up'], [14_000, 'yellow', 'up'], [19_500, 'yellow', 'up'], [19_600, 'orange', 'up'],
  ])('%i m is %s %s', (m, color, caret) => {
    expect(look(board(W, m))).toEqual([color, caret]);
  });

  it('names the end that was missed', () => {
    expect(offLineOf(board(W, 7000))).toEqual({ caret: 'down', unit: 'km', actual: '7', planned: '8' });
    expect(offLineOf(board(W, 14_000))).toEqual({ caret: 'up', unit: 'km', actual: '14', planned: '13' });
    expect(offLineOf(board(W, 10_100))).toBeNull();
  });

  it('both ends go out beside plannedM, which stays the middle', () => {
    expect(board(W, 10_100)).toMatchObject({ plannedM: 10_500, plannedMinM: 8000, plannedMaxM: 13_000 });
    expect(boardRow(graded(W, null), DAY)).toMatchObject({ plannedMinM: 8000, plannedMaxM: 13_000, compliance: { color: 'grey' } });
  });

  it('not run: red once the day has passed, as before', () => {
    expect(look(board(W, null))).toEqual(['red', null]);
  });
});

describe('judged as before', () => {
  it('one number keeps its ±20%, and has no range fields', () => {
    expect(look(board(km(10, 10), 8100))).toEqual(['green', null]);
    expect(look(board(km(10), 11_900))).toEqual(['green', null]);
    expect(look(board(km(10, 10), 7000))).toEqual(['yellow', 'down']);
    expect(offLineOf(board(km(10, 10), 7000))).toMatchObject({ planned: '10' });
    expect(plannedRangeFields(graded(km(10, 10), 8100))).toEqual({});
  });

  it('a range this app only estimated from time and pace is not a written one', () => {
    const w = km(undefined, undefined, [step({ durationType: 'time', durationValue: 3000, targetType: 'pace', targetPaceMinPerKm: 280, targetPaceMaxPerKm: 360 })]);
    const r = graded(w, 7500);
    expect(r.distance.plannedMax).toBeGreaterThan(r.distance.plannedMin);
    expect(plannedRangeFields(r)).toEqual({});
    expect(writtenRange(r)).toBeNull();
    expect(boardRow(r, TODAY).compliance).toEqual(complianceOf({
      date: DAY, today: TODAY, completed: true, plannedM: (r.distance.plannedMin + r.distance.plannedMax) / 2, actualM: 7500, plannedSec: 3000, actualSec: 3000,
    }));
  });
});

describe('40–60 minutes, written by the coach', () => {
  const W = time(40, 60);
  it.each([[40, 'green', null], [60, 'green', null], [39, 'green', null], [61, 'green', null], [38, 'yellow', 'down'], [62, 'yellow', 'up'], [19, 'orange', 'down'], [91, 'orange', 'up']])('%i minutes is %s %s', (min, color, caret) => {
    const r = board(W, min * 200, min * 60);
    expect(look(r)).toEqual([color, caret]);
    expect(r.compliance.measure).toBe('time');
  });
  it('carries both ends in seconds and names the missed one', () => {
    const r = board(W, 6000, 35 * 60);
    expect(r).toMatchObject({ plannedSec: 2400, plannedMinSec: 2400, plannedMaxSec: 3600 });
    expect(r).not.toHaveProperty('plannedMinM');
    expect(offLineOf(r)).toEqual({ caret: 'down', unit: 'min', actual: '35', planned: '40' });
  });
  it('withTime: false holds back the time and keeps the km (the week board, for a trainee without a test)', () => {
    const r = graded(time(40, 60, { distanceMinKm: 8, distanceMaxKm: 13 }), 9000);
    expect(plannedRangeFields(r)).toEqual({ plannedMinM: 8000, plannedMaxM: 13_000, plannedMinSec: 2400, plannedMaxSec: 3600 });
    expect(plannedRangeFields(r, { withTime: false })).toEqual({ plannedMinM: 8000, plannedMaxM: 13_000 });
  });
  it('a step whose time is a guess: no written time range for the session', () => {
    expect(plannedRangeFields(graded(time(40, 60, {}, [step({ order: 2, type: 'cooldown', durationType: 'open', durationValue: undefined })]), 9000))).toEqual({});
  });
  it('km the coach wrote decide, also when they are one number', () => {
    const r = board(time(40, 60, { distanceMinKm: 10, distanceMaxKm: 10 }), 10_000, 70 * 60);
    expect(r.compliance).toMatchObject({ color: 'green', measure: 'distance' });
    expect(r).toMatchObject({ plannedMinSec: 2400, plannedMaxSec: 3600 });
  });
});

describe('the workout sheet and its table', () => {
  const sheet = (w: ParsedWorkout, m: number, sec?: number) => buildWorkoutSheet({ row: graded(w, m, sec), tolerances: DEFAULT_TOLERANCES, today: TODAY, activity: null, feedback: null });
  it('the sheet says what the board says', () => {
    for (const m of [7000, 7750, 7770, 10_100, 13_380, 13_400, 14_000]) {
      const caret = board(km(8, 13), m).compliance.caret;
      expect(sheet(km(8, 13), m).distance.verdict?.kind, `${m}`).toBe(caret === 'down' ? 'less' : caret === 'up' ? 'more' : 'on');
    }
  });
  it('the plan / done table carries both ends, and planned and diff as before', () => {
    const table = (w: ParsedWorkout, m: number, sec?: number) => workoutDone({ row: graded(w, m, sec), sheet: sheet(w, m, sec), steps: [], expectedLoad: null, actualLoad: null, hr: { cap: null, actual: null } })!.table;
    expect(table(km(8, 13), 8200).find((r) => r.key === 'distance')).toMatchObject({ planned: 10_500, plannedMin: 8000, plannedMax: 13_000, done: 8200, diff: -2300, tone: 'good' });
    expect(table(time(40, 60), 12_000, 3600).find((r) => r.key === 'time')).toMatchObject({ planned: 2400, plannedMin: 2400, plannedMax: 3600 });
    expect(table(km(10, 10), 10_000).every((r) => !('plannedMin' in r))).toBe(true);
  });
});

describe('low and high of a week, beside the sums', () => {
  const plan = (...ws: ParsedWorkout[]) => ws.map((w) => buildPlannedWorkout(w, DAY));
  it('only a written range opens them', () => {
    expect(plannedEndsMetres(plan(km(8, 13), km(10, 10), km(6)))).toEqual({ min: 24_000, max: 29_000 });
    const guess = plan(km(undefined, undefined, [step({ durationType: 'time', durationValue: 3000, targetType: 'pace', targetPaceMinPerKm: 280, targetPaceMaxPerKm: 360 })]));
    expect(plannedEndsMetres(guess)).toEqual({ min: plannedMidpointMetres(guess), max: plannedMidpointMetres(guess) });
    expect(plannedEndsMetres([])).toEqual({ min: 0, max: 0 });
  });
  it("the board's rows and the coach's week give the same ends", () => {
    expect(plannedKmEnds([board(km(8, 13), null), board(km(10, 10), null)])).toEqual({ plannedKmMin: 18, plannedKmMax: 23 });
    expect(weekKm('2026-12-20', TODAY, plan(km(8, 13), km(10, 10)), [])).toMatchObject({ planned: 20.5, plannedMin: 18, plannedMax: 23, plannedToDate: 20.5, plannedToDateMin: 18, plannedToDateMax: 23 });
  });
});

describe('the percent of a written range (rangePct), beside the old one', () => {
  const home = (w: ParsedWorkout, m: number) => {
    const { status, pct, rangePct } = graded(w, m).distance;
    return rowStatus({ date: DAY, today: TODAY, completed: true, distanceStatus: status, distancePct: pct, distanceRangePct: rangePct, score: null });
  };
  const cell = (w: ParsedWorkout, m: number | null, sec?: number) => gridCells([DAY], TODAY, [graded(w, m, sec)], [])[0];

  it('is of the low end below it, 100 inside it (with the 3%), of the top above it', () => {
    const got = [4000, 7000, 7750, 7770, 8000, 10_100, 13_000, 13_380, 13_400, 19_500].map((m) => cell(km(8, 13), m).rangePct);
    expect(got).toEqual([50, 88, 97, 100, 100, 100, 100, 100, 103, 150]);
  });
  it('pct stays what older apps print, against the middle', () => {
    expect(cell(km(8, 13), 8000)).toMatchObject({ pct: 76, rangePct: 100, plannedKm: 10.5 });
    expect(home(km(8, 13), 7000)).toEqual({ kind: 'partial', pct: 67, rangePct: 88 });
    expect(home(km(8, 13), 8000)).toEqual({ kind: 'done', score: null });
    const sheet = buildWorkoutSheet({ row: graded(km(8, 13), 7000), tolerances: DEFAULT_TOLERANCES, today: TODAY, activity: null, feedback: null });
    expect(sheet).toMatchObject({ status: { pct: 67, rangePct: 88 }, badge: { value: 67, kind: 'plan' } });
  });
  it('a written time works the same', () => {
    expect([30, 50, 66].map((min) => cell(time(40, 60), 9000, min * 60).rangePct)).toEqual([75, 100, 110]);
  });
  it('one number, our own estimate and a day not run have no rangePct', () => {
    const guess = km(undefined, undefined, [step({ durationType: 'time', durationValue: 3000, targetType: 'pace', targetPaceMinPerKm: 280, targetPaceMaxPerKm: 360 })]);
    for (const c of [cell(km(10, 10), 7000), cell(guess, 5000), cell(km(8, 13), null)]) expect(c).not.toHaveProperty('rangePct');
    expect(home(km(10, 10), 7000)).toEqual({ kind: 'partial', pct: 70 });
    expect(graded(guess, 5000).distance).not.toHaveProperty('rangePct');
  });
});
