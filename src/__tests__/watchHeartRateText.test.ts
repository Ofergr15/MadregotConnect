// A heart-rate step reached Garmin with nothing on it. It says the heart rate now: text only,
// no target, so nothing beeps.
import { describe, expect, it } from 'vitest';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { previewItems } from '@/lib/plans/watch-preview';
import type { WorkoutStep } from '@/lib/ai/types';

const step = (o: Partial<WorkoutStep>) => ({ order: 1, type: 'active', durationType: 'time', durationValue: 600, targetType: 'heart_rate', ...o }) as WorkoutStep;
const onGarmin = (s: WorkoutStep) => convertToGarminWorkout({ dayOfWeek: 2, name: 'x', steps: [s] } as never, {}, { paceTarget: true }).workoutSegments[0].workoutSteps[0];

describe('the heart rate on a Garmin step', () => {
  it.each([
    ['a range', { targetHrMinPct: 88, targetHrMaxPct: 93 }, '88-93% דופק'],
    ['one number', { targetHrMinPct: 70 }, '70% דופק'],
    ['beats, not a percentage', { targetHrMinPct: 150, targetHrMaxPct: 160 }, 'דופק 150-160'],
    ["after the coach's note", { targetHrMinPct: 88, targetHrMaxPct: 93, notes: 'ג׳ל' }, 'ג׳ל 88-93% דופק'],
    ['once, when the note already says it', { targetHrMinPct: 88, targetHrMaxPct: 93, notes: 'דופק 88–93%' }, 'דופק 88–93%'],
    ['not taken for a pace in the note', { targetHrMinPct: 88, notes: '8 חזרות' }, '8 חזרות 88% דופק'],
  ])('%s', (_n, o, text) => {
    const s = onGarmin(step(o));
    expect(s.description).toBe(text);
    expect(s.targetType.workoutTargetTypeKey).toBe('no.target');
    expect(s.targetValueOne).toBeUndefined();
    expect(previewItems({ dayOfWeek: 2, name: 'x', steps: [step(o)] } as never)).toMatchObject([{ text }]);
  });

  it('a step with no heart rate set stays as it was', () => {
    expect(onGarmin(step({})).description).toBeUndefined();
    expect(onGarmin(step({ targetType: 'no_target', targetHrMinPct: 88 })).description).toBeUndefined();
  });
});
