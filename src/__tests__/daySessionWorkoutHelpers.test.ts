import { describe, expect, it } from 'vitest';
import {
  hasRunning,
  isQuickShape,
  MAX_STEPS,
  parseClubText,
  renumber,
  validateWorkoutSteps,
  workoutSummary,
  workoutTotals,
} from '@/lib/day-session/workout';
import type { WorkoutStep } from '@/lib/ai/types';

const run = (extra: Partial<WorkoutStep> = {}): WorkoutStep =>
  ({ order: 0, type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'no_target', ...extra }) as WorkoutStep;
const rest = (extra: Partial<WorkoutStep> = {}): WorkoutStep =>
  ({ order: 0, type: 'rest', durationType: 'time', durationValue: 60, targetType: 'no_target', ...extra }) as WorkoutStep;

describe('renumber', () => {
  it('numbers each level from 1', () => {
    const out = renumber([run(), { ...run({ repeatCount: 3 }), repeatSteps: [run(), rest()] }]);
    expect(out.map((s) => s.order)).toEqual([1, 2]);
    expect(out[1].repeatSteps?.map((s) => s.order)).toEqual([1, 2]);
  });
});

describe('hasRunning', () => {
  it('is false for rests only, true when a run hides inside a repeat', () => {
    expect(hasRunning([rest(), rest({ type: 'recovery' })])).toBe(false);
    expect(hasRunning([rest(), { ...rest(), repeatCount: 2, repeatSteps: [run()] }])).toBe(true);
    expect(hasRunning([])).toBe(false);
  });
});

describe('isQuickShape', () => {
  it('recognises the old quick rows by `kind` without `type`', () => {
    expect(isQuickShape([{ kind: 'run' }])).toBe(true);
    expect(isQuickShape([{ type: 'active', durationType: 'open' }])).toBe(false);
    expect(isQuickShape([null, 3, 'x'])).toBe(false);
  });
});

describe('validateWorkoutSteps', () => {
  it('rejects non-lists, empty lists and over-long lists', () => {
    expect(validateWorkoutSteps('x')).toBe('steps must be a list');
    expect(validateWorkoutSteps([])).toBe('steps empty');
    expect(validateWorkoutSteps(Array(MAX_STEPS + 1).fill(run()))).toBe(`at most ${MAX_STEPS} steps`);
  });

  it('rejects a session with no running', () => {
    expect(validateWorkoutSteps([rest()])).toBe('steps hold no running');
  });

  it('names the offending step and field', () => {
    expect(validateWorkoutSteps([run({ type: 'bogus' as never })])).toBe('step 1: type');
    expect(validateWorkoutSteps([run(), run({ durationValue: 0 })])).toBe('step 2: duration out of range');
    expect(validateWorkoutSteps([run({ targetType: 'pace', targetPaceMinPerKm: 60 })])).toBe('step 1: pace out of range');
    expect(validateWorkoutSteps([run({ durationMaxValue: 10 })])).toBe('step 1: durationMaxValue');
  });

  it('refuses a repeat inside a repeat and a bad repeat count', () => {
    const nested = { ...run({ repeatCount: 2 }), repeatSteps: [{ ...run({ repeatCount: 2 }), repeatSteps: [run()] }] };
    expect(validateWorkoutSteps([nested])).toBe('step 1.1: a repeat inside a repeat');
    expect(validateWorkoutSteps([{ ...run({ repeatCount: 0 }), repeatSteps: [run()] }])).toBe('step 1: repeat count');
  });

  it('keeps only known fields, trims and caps notes, and renumbers', () => {
    const out = validateWorkoutSteps([{ ...run(), junk: 1, notes: `  ${'x'.repeat(400)}  ` }, run()]);
    expect(Array.isArray(out)).toBe(true);
    const steps = out as WorkoutStep[];
    expect(steps.map((s) => s.order)).toEqual([1, 2]);
    expect('junk' in steps[0]).toBe(false);
    expect(steps[0].notes).toHaveLength(300);
  });
});

describe('workoutTotals / workoutSummary', () => {
  it('counts every repetition of a block, run distance first', () => {
    const block = (count: number) =>
      renumber([run({ durationValue: 2000 }), { ...run({ durationValue: 400, repeatCount: count }), repeatSteps: [run({ durationValue: 400 }), rest()] }]);
    const one = workoutTotals(block(1));
    const five = workoutTotals(block(5));
    expect(one.distanceM).toBeGreaterThanOrEqual(2400);
    expect(five.distanceM).toBeGreaterThanOrEqual(4000);
    expect(five.distanceM).toBeGreaterThan(one.distanceM);
    expect(five.durationSec).toBeGreaterThan(one.durationSec);
  });

  it('summarises a repeat as count × work and skips rests', () => {
    const steps = renumber([rest(), { ...run({ durationValue: 200, repeatCount: 15 }), repeatSteps: [run({ durationValue: 200 }), rest()] }]);
    expect(workoutSummary(steps)).toContain('15 ×');
    expect(workoutSummary([rest()])).toBe('');
  });
});

describe('parseClubText', () => {
  it('reads a pace per pack from the club notation', () => {
    const { steps, unknown } = parseClubText('6x1000 3:30 (3:40) ((3:50))');
    expect(unknown).toEqual([]);
    const rep = steps[0];
    expect(rep.repeatCount).toBe(6);
    expect(rep.targetPaceMinPerKm).toBe(210);
    expect(rep.group2Pace).toEqual({ min: 220, max: 220 });
    expect(rep.group3Pace).toEqual({ min: 230, max: 230 });
  });

  it('gives all packs the same pace when only one is written', () => {
    const rep = parseClubText('8x400 3:30').steps[0];
    expect(rep.group2Pace).toEqual({ min: 210, max: 210 });
    expect(rep.group3Pace).toEqual({ min: 210, max: 210 });
  });

  it('returns nothing for blank text', () => {
    expect(parseClubText('  \n ').steps).toEqual([]);
  });
});
