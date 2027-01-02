// A week with four packs was read well and the iPhone said the reading failed (2.1.2027): the steps inside a repeat had no `order`.
import { expect, it } from 'vitest';
import { numberSteps, numberWeek } from '@/lib/ai/step-order';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import type { ParsedWeeklyPlan, ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { buildStepDescription } from '@/lib/garmin/converter';
import { jobView } from '@/lib/plan-builder/server';
import { packCopies, packWeekForWatch } from '@/lib/plans/pack-copies';

const run = (notes: string, a: number, b: number, c: number) => ({
  type: 'interval', durationType: 'time', durationValue: 45, targetType: 'pace', targetPaceMinPerKm: a, targetPaceMaxPerKm: a,
  group2Pace: { min: b, max: b }, group3Pace: { min: c, max: c }, notes,
}) as unknown as WorkoutStep;
// The shape the model gave: numbers outside, none inside.
const week = () => ({ workouts: [{ dayOfWeek: 2, name: 'שלישי', steps: [
  { order: 1, type: 'warmup', durationType: 'distance', durationValue: 2000, targetType: 'no_target' },
  { order: 2, type: 'interval', durationType: 'open', targetType: 'no_target', repeatCount: 3, repeatSteps: [
    run('3:40 (3:50) ((4:00)) (((4:10)))', 220, 230, 240), { type: 'rest', durationType: 'time', durationValue: 60, targetType: 'no_target' }] },
] }] }) as unknown as ParsedWeeklyPlan;

it('a stored reading is answered with every step numbered, inside a repeat too', () => {
  const stored = week();
  const { result } = jobView({ id: 'j', status: 'done', stage: 'done', created_at: '2027-01-02T13:27:22Z', result: { ...stored, flagCount: 8 } }) as { result: ParsedWeeklyPlan & { flagCount: number } };
  const steps = result.workouts[0].steps;
  expect(steps.map((s) => s.order)).toEqual([1, 2]);
  expect(steps[1].repeatSteps!.map((s) => s.order)).toEqual([1, 2]);
  expect(result.flagCount).toBe(8);
});

it('a number that is there stays, and a list with nothing missing is the same list', () => {
  const whole = [{ order: 4 }, { order: 7, repeatSteps: [{ order: 2 }] }] as unknown as WorkoutStep[];
  expect(numberSteps(whole)).toBe(whole);
  for (const other of [null, {}, { workouts: [{ dayOfWeek: 1 }] }]) expect(numberWeek(other)).toEqual(other);
});

it('the fourth pack\'s pace is on the watch of every pack, after the other three', () => {
  for (const stored of [numberWeek(week()), splitIntoGroups(numberWeek(week()))]) for (const key of ['group1', 'group2', 'group3'] as const) {
    const [tuesday] = packWeekForWatch(packCopies(stored)!, key) as ParsedWorkout[];
    expect(buildStepDescription(tuesday.steps[1].repeatSteps![0], {} as never)).toBe('3:40 (3:50) ((4:00)) (((4:10)))');
  }
});
