import { describe, expect, it } from 'vitest';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { narrowExecutedWorkout, stepPaceBand } from '@/lib/garmin/executed-workout';
import { narrowLaps, normalizeStoredLaps } from '@/lib/garmin/laps';
import {
  formatPaceRange,
  getDefaultPaceProfile,
  joinGroupPaces,
  paceToMetersPerSecond,
  parsePaceString,
  stepPaceTokens,
} from '@/lib/garmin/pace';
import { paceAt, paceOverDistance, type ActivityStream } from '@/lib/garmin/streams';

// The ends of the pace scale across the whole garmin folder: faster than 3:00/km
// (a stride, a 400 m rep), slower than 10:00/km (a walk recovery, where minutes
// grow a second digit) and no distance at all, where every formula here divides
// by zero. pace.test.ts covers the helpers at ordinary and sub-minute paces.

describe('pace helpers: sub-3:00 and over 10:00', () => {
  it.each([
    ['2:59', 179],
    ['2:05', 125],
    ['10:01', 601],
    ['12:30', 750],
    ['59:59', 3599],
    ['60:00', 3600],
  ])('%s is %s s/km, both ways', (text, sec) => {
    expect(parsePaceString(text)).toBe(sec);
    expect(formatPaceRange(sec)).toBe(text);
  });

  it('a range can cross 3:00 and 10:00', () => {
    expect(formatPaceRange(175, 185)).toBe('2:55–3:05');
    expect(formatPaceRange(590, 610)).toBe('9:50–10:10');
  });

  it('rounding carries across both boundaries', () => {
    expect(formatPaceRange(179.4)).toBe('2:59');
    expect(formatPaceRange(179.5)).toBe('3:00');
    expect(formatPaceRange(599.5)).toBe('10:00');
  });

  it('converts to the speed Garmin wants', () => {
    expect(paceToMetersPerSecond(160)).toBe(6.25);
    expect(paceToMetersPerSecond(625)).toBe(1.6);
  });

  it('keeps the club bracket notation', () => {
    expect(joinGroupPaces(stepPaceTokens({
      targetType: 'pace',
      targetPaceMinPerKm: 170,
      group2Pace: { min: 178, max: 182 },
      group3Pace: { min: 605, max: 605 },
    }))).toBe('2:50 (2:58–3:02) ((10:05))');
  });
});

describe('converter: watch pace zone at the extremes', () => {
  const convert = (step: Partial<WorkoutStep>) => {
    const full = {
      order: 1, type: 'interval', durationType: 'distance', durationValue: 400, targetType: 'pace', ...step,
    } as WorkoutStep;
    const workout = { name: 'test', dayOfWeek: 0, steps: [full] } as unknown as ParsedWorkout;
    return convertToGarminWorkout(workout, getDefaultPaceProfile(), { paceTarget: true })
      .workoutSegments[0].workoutSteps[0];
  };

  it('a 2:50 rep gets ±1.5%: 2:47–2:53, faster bound first', () => {
    const s = convert({ targetPaceMinPerKm: 170 });
    expect(s.targetType.workoutTargetTypeKey).toBe('pace.zone');
    expect(s.targetValueOne).toBeCloseTo(1000 / 167, 6);
    expect(s.targetValueTwo).toBeCloseTo(1000 / 173, 6);
    expect(s.description).toBe('2:50');
  });

  // Owner 2026-12-22: recovery/rest steps never beep, so the slow extreme is checked on an
  // easy step (same ±5% band) and the recovery keeps only its pace text.
  it('a 10:40 easy step gets ±5%: 10:08–11:12; a 10:40 recovery gets no zone', () => {
    const s = convert({ type: 'warmup', targetPaceMinPerKm: 640 });
    expect(s.targetValueOne).toBeCloseTo(1000 / 608, 6);
    expect(s.targetValueTwo).toBeCloseTo(1000 / 672, 6);
    expect(s.description).toBe('10:40');
    const r = convert({ type: 'recovery', targetPaceMinPerKm: 640 });
    expect(r.targetType.workoutTargetTypeKey).toBe('no.target');
    expect(r.targetValueOne).toBeUndefined();
    expect(r.description).toBe('10:40');
  });

  it('a pace of 0 is no target, never an infinite speed', () => {
    const s = convert({ targetPaceMinPerKm: 0 });
    expect(s.targetType.workoutTargetTypeKey).toBe('no.target');
    expect(s.targetValueOne).toBeUndefined();
    expect(s.targetValueTwo).toBeUndefined();
  });

  it('a zero-distance step carries no end value', () => {
    expect(convert({ targetPaceMinPerKm: 170, durationValue: 0 }).endConditionValue).toBeUndefined();
  });
});

// Both readers of laps divide duration by distance, so both get the same cases.
describe.each([
  ['narrowLaps', narrowLaps],
  ['normalizeStoredLaps', normalizeStoredLaps],
])('%s: lap pace at the extremes', (_name, read) => {
  it.each([
    ['400 m in 68 s', 400, 68, 170],
    ['100 m in 15 s', 100, 15, 150],
    ['50 m walked in 45 s', 50, 45, 900],
    ['1 km in 10:20', 1000, 620, 620],
  ])('%s', (_label, distance, duration, pace) => {
    expect(read([{ distance, duration }])[0].averagePace).toBe(pace);
  });

  it.each([[0], [null], [undefined]])('distance %s keeps the lap but gives it no pace', (distance) => {
    const [lap] = read([{ distance, duration: 45, avgGradeAdjustedSpeed: 1.2 }]);
    expect(lap).toMatchObject({ distance: 0, duration: 45, averagePace: null });
    expect(lap.gradeAdjustedPace).toBeUndefined();
  });

  it('no distance and no time is dropped', () => {
    expect(read([{ distance: 0, duration: 0 }])).toEqual([]);
  });

  it('grade-adjusted speed converts at both ends, and 0 m/s is no pace', () => {
    const gap = (avgGradeAdjustedSpeed: number) =>
      read([{ distance: 400, duration: 90, avgGradeAdjustedSpeed }])[0].gradeAdjustedPace;
    expect(gap(6.25)).toBe(160);
    expect(gap(1.6)).toBe(625);
    expect(gap(0)).toBeUndefined();
  });
});

describe('paceAt: sample speed at the extremes', () => {
  const at = (cmps: number) => paceAt({ t: [0], d: [0], v: [cmps] }, 0);

  it('sub-3:00 and over 10:00', () => {
    expect(at(625)).toBe(160);
    expect(at(160)).toBe(625);
  });

  it('0.2 m/s is the slowest speed that is still a pace', () => {
    expect(at(20)).toBe(5000);
    expect(at(19)).toBeNull();
  });
});

describe('paceOverDistance: extremes and zero distance', () => {
  it('a sub-3:00 rep and the walk after it each get their own pace', () => {
    // 400 m in 68 s (2:50/km), then 100 m walked in 75 s (12:30/km).
    const series: ActivityStream = { t: [0, 34, 68, 143], d: [0, 200, 400, 500] };
    expect(paceOverDistance(series, 0, 400)).toBe(170);
    expect(paceOverDistance(series, 400, 500)).toBe(750);
  });

  it('is null when time passed but no ground was covered', () => {
    expect(paceOverDistance({ t: [0, 60, 120], d: [0, 0, 0] }, 0, 1000)).toBeNull();
  });

  it('is null when ground was covered in no time', () => {
    expect(paceOverDistance({ t: [10, 10], d: [0, 100] }, 0, 100)).toBeNull();
  });

  it('is null for an empty stream, a reversed window and one past the end', () => {
    const series: ActivityStream = { t: [0, 100], d: [0, 500] };
    expect(paceOverDistance({ t: [], d: [] }, 0, 1000)).toBeNull();
    expect(paceOverDistance(series, 500, 0)).toBeNull();
    expect(paceOverDistance(series, 600, 900)).toBeNull();
  });

  it('50 m is the shortest window that gets a pace', () => {
    expect(paceOverDistance({ t: [0, 8], d: [0, 50] }, 0, 50)).toBe(160);
    expect(paceOverDistance({ t: [0, 8], d: [0, 49] }, 0, 49)).toBeNull();
  });
});

describe('executed workout: step pace band at the extremes', () => {
  const step = (fields: Record<string, unknown>) =>
    narrowExecutedWorkout([{ steps: [{ stepIndex: 0, intensity: 'INTERVAL', ...fields }] }])!.steps[0];
  const speed = (targetValueLow: number, targetValueHigh: number) =>
    stepPaceBand(step({ targetType: 'SPEED', targetValueLow, targetValueHigh }), 1);

  it('a machine speed target flips into a fast-to-slow pace band', () => {
    expect(speed(5.8, 6.25)).toEqual({ min: 160, max: 172 });
    expect(speed(1.5, 1.6)).toEqual({ min: 625, max: 667 });
  });

  it('a 0 m/s bound is no target, not an infinite pace', () => {
    expect(speed(0, 6.25)).toBeNull();
    expect(speed(0, 0)).toBeNull();
  });

  it("reads the coach's note per lane at sub-3:00 and over 10:00", () => {
    const fast = step({ notes: '2:50 (2:58) ((3:05))' });
    expect(([1, 2, 3] as const).map(lane => stepPaceBand(fast, lane)?.min)).toEqual([170, 178, 185]);
    expect(stepPaceBand(step({ notes: '10:30' }), 2)).toEqual({ min: 630, max: 630 });
  });
});
