import { describe, it, expect } from 'vitest';
import { workoutToShareText, shareTextForDay } from '@/lib/workout-share';
import type { GroupedWeeklyPlans, ParsedWorkout, WorkoutStep } from '@/lib/ai/types';

// Edge cases of the shared workout text; the basic notation is also covered in
// workoutShareText.test.ts. Synthetic data only.
const step = (over: Partial<WorkoutStep> = {}): WorkoutStep => ({
  order: 1,
  type: 'active',
  durationType: 'distance',
  durationValue: 1000,
  targetType: 'no_target',
  ...over,
});
const paced = (min: number, max?: number): Partial<WorkoutStep> => ({
  targetType: 'pace',
  targetPaceMinPerKm: min,
  targetPaceMaxPerKm: max,
});
const timed = (sec: number, max?: number): Partial<WorkoutStep> => ({
  durationType: 'time',
  durationValue: sec,
  durationMaxValue: max,
});
const open: Partial<WorkoutStep> = { durationType: 'open', durationValue: undefined };
const workout = (steps: WorkoutStep[], over: Partial<ParsedWorkout> = {}): ParsedWorkout => ({
  dayOfWeek: 2,
  name: 'Session',
  steps,
  ...over,
});
const one = (over: Partial<WorkoutStep>) => workoutToShareText(workout([step(over)]));
const grouped = (
  g1: ParsedWorkout[],
  g2: ParsedWorkout[] = [],
  g3: ParsedWorkout[] = [],
): GroupedWeeklyPlans => ({ group1: { workouts: g1 }, group2: { workouts: g2 }, group3: { workouts: g3 } });

describe('workoutToShareText', () => {
  it('renders a whole session in step order', () => {
    const session = (rep: number) =>
      workout([
        step({ type: 'warmup', durationValue: 2000, ...paced(300) }),
        step({
          ...open,
          repeatCount: 4,
          repeatSteps: [
            step({ type: 'interval', ...paced(rep) }),
            step({ type: 'recovery', ...timed(90) }),
          ],
        }),
        step({ type: 'cooldown', ...open }),
      ]);
    expect(workoutToShareText(session(210), session(220), session(230))).toBe(
      ['Warm-up 2km @ 5:00', '4×', '1km @ 3:30 (3:40) ((3:50))', '1min 30sec recovery', 'Cool-down'].join('\n'),
    );
  });

  it.each([
    [400, '400m'],
    [999, '999m'],
    [1000, '1km'],
    [1250, '1.25km'],
    [1500, '1.5km'],
    [10_000, '10km'],
    [21_097, '21.1km'],
  ])('renders %i m as %s', (durationValue, text) => {
    expect(one({ durationValue })).toBe(text);
  });

  it.each([
    [45, undefined, '45sec'],
    [60, undefined, '1min'],
    [90, undefined, '1min 30sec'],
    [4200, undefined, '70min'],
    [2400, 3000, '40–50min'],
    [45, 60, '45sec–1min'],
    [2400, 2400, '40min'], // not a range
  ])('renders %s s (max %s) as %s', (sec, max, text) => {
    expect(one(timed(sec, max))).toBe(text);
  });

  it('keeps a time range on a warm-up and in front of a pace', () => {
    expect(one({ type: 'warmup', ...timed(600, 900) })).toBe('Warm-up 10–15min');
    expect(one({ ...timed(2400, 3000), ...paced(300) })).toBe('40–50min @ 5:00');
  });

  it('renders a pace range only when the two ends differ', () => {
    expect(one(paced(210, 220))).toBe('1km @ 3:30–3:40');
    expect(one(paced(210, 210))).toBe('1km @ 3:30');
    expect(one(paced(210))).toBe('1km @ 3:30');
  });

  it('skips the token of a group with no pace, keeping the others in their own brackets', () => {
    const at = (sec: number) => workout([step(paced(sec))]);
    const none = workout([step()]);
    expect(workoutToShareText(at(210), undefined, at(230))).toBe('1km @ 3:30 ((3:50))');
    expect(workoutToShareText(at(210), workout([]), at(210))).toBe('1km @ 3:30');
    expect(workoutToShareText(none, at(220), at(230))).toBe('1km @ (3:40) ((3:50))');
  });

  it('ignores pace numbers on a step that is not pace-targeted', () => {
    expect(one({ ...paced(210), targetType: 'heart_rate' })).toBe('1km');
  });

  it('prints effort notes only when there is no pace', () => {
    expect(one({ ...timed(120), notes: '  All-Out  ' })).toBe('2min @ All-Out');
    expect(one({ ...paced(210), notes: 'strong' })).toBe('1km @ 3:30');
    expect(one({ ...open, notes: 'easy jog' })).toBe('easy jog');
  });

  it('labels a bare rest and drops a step with nothing to say', () => {
    expect(one({ type: 'rest', ...open })).toBe('recovery');
    expect(workoutToShareText(workout([step(open), step()]))).toBe('1km');
    expect(workoutToShareText(workout([]))).toBe('');
  });

  it('treats a repeat with no sub-steps as an ordinary step', () => {
    expect(one({ repeatCount: 3, repeatSteps: [] })).toBe('1km');
  });
});

describe('shareTextForDay', () => {
  it('picks only the requested day and zips the three groups', () => {
    const week = (sec: number) => [
      workout([step({ durationValue: 8000 })], { dayOfWeek: 0 }),
      workout([step(paced(sec))]),
    ];
    const plans = grouped(week(210), week(220), week(230));
    expect(shareTextForDay(plans, 2)).toBe('1km @ 3:30 (3:40) ((3:50))');
    expect(shareTextForDay(plans, 0)).toBe('8km');
    expect(shareTextForDay(plans, 5)).toBeNull();
  });

  it('returns null when the steps render to nothing', () => {
    expect(shareTextForDay(grouped([workout([step(open)])]), 2)).toBeNull();
  });

  it('survives a stored plan with a missing group', () => {
    const partial = { group1: { workouts: [workout([step(paced(210))])] } } as GroupedWeeklyPlans;
    expect(shareTextForDay(partial, 2)).toBe('1km @ 3:30');
    expect(shareTextForDay({} as GroupedWeeklyPlans, 2)).toBeNull();
  });

  it('pairs unkeyed sessions by position only when the counts match', () => {
    const day = (a: number, b: number) => [
      workout([step(paced(a))], { partIndex: 1 }),
      workout([step(paced(b))], { partIndex: 2 }),
    ];
    expect(shareTextForDay(grouped(day(210, 240), day(220, 250)), 2)).toBe(
      'חלק 1:\n1km @ 3:30 (3:40)\n\nחלק 2:\n1km @ 4:00 (4:10)',
    );
    expect(shareTextForDay(grouped(day(210, 240), [day(220, 250)[1]]), 2)).toBe(
      'חלק 1:\n1km @ 3:30\n\nחלק 2:\n1km @ 4:00',
    );
  });

  it('numbers parts by partIndex and leaves out an empty one', () => {
    const plans = grouped([
      workout([step({ durationValue: 3000 })], { partKind: 'warmup', partIndex: 1 }),
      workout([step(open)], { partKind: 'test', partIndex: 2 }),
      workout([step({ durationValue: 5000 })], { partKind: 'main', partIndex: 3, optional: true }),
    ]);
    expect(shareTextForDay(plans, 2)).toBe('חלק 1:\n3km\n\nחלק 3 (אופציה):\n5km');
  });
});
