import { describe, it, expect } from 'vitest';
import {
  planEstimateOptions,
  totalDistanceMeters,
  workoutDistanceEstimated,
  workoutDistanceMeters,
  workoutDistanceRangeMeters,
} from '@/lib/workout-distance';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';

// Focused tests for every export of src/lib/workout-distance.ts, the distance door
// onto lib/plans/step-estimate.ts. workoutDistance.test.ts covers the basic
// arithmetic; this file pins provenance, the coach's note as a source, the
// recovery band, caller options, the week-tuned easy band behind
// totalDistanceMeters, and two edge cases (one-sided paces, a reversed coach range).
// Synthetic data only.

function step(over: Partial<WorkoutStep> = {}): WorkoutStep {
  return { order: 1, type: 'active', durationType: 'distance', durationValue: 1000, targetType: 'no_target', ...over } as WorkoutStep;
}
function workout(steps: WorkoutStep[], over: Partial<ParsedWorkout> = {}): ParsedWorkout {
  return { dayOfWeek: 0, name: 'Run', steps, ...over } as ParsedWorkout;
}
const timed = (sec: number, over: Partial<WorkoutStep> = {}) => step({ durationType: 'time', durationValue: sec, ...over });

describe('workoutDistanceEstimated: where the figure came from', () => {
  it('is coach for a range printed on the plan, and ignores the steps', () => {
    expect(workoutDistanceEstimated(workout([step({ durationValue: 1 })], { distanceMinKm: 9, distanceMaxKm: 11 })))
      .toEqual({ range: { min: 9000, max: 11_000 }, from: 'coach' });
  });

  it('is measured for distance steps', () => {
    expect(workoutDistanceEstimated(workout([step({ durationValue: 4000 }), step({ durationValue: 1000 })])))
      .toEqual({ range: { min: 5000, max: 5000 }, from: 'measured' });
  });

  it('is derived for a time step with its own pace', () => {
    expect(workoutDistanceEstimated(workout([timed(1500, { targetPaceMinPerKm: 300, targetPaceMaxPerKm: 300 })])))
      .toEqual({ range: { min: 5000, max: 5000 }, from: 'derived' });
  });

  it('is derived when the pace is read from the step note', () => {
    // 60 min at "4:50-5:30" → 3600/330 .. 3600/290 km.
    expect(workoutDistanceEstimated(workout([timed(3600, { notes: 'קל 4:50-5:30' })])))
      .toEqual({ range: { min: 10_909, max: 12_414 }, from: 'derived' });
  });

  it('is assumed for an unpaced time step, and takes the weakest part for a mix', () => {
    expect(workoutDistanceEstimated(workout([step({ durationValue: 2000 }), timed(1800)])).from).toBe('assumed');
  });

  it('is none for a workout with nothing to go on', () => {
    expect(workoutDistanceEstimated(workout([step({ durationType: 'open' })])))
      .toEqual({ range: { min: 0, max: 0 }, from: 'none' });
    expect(workoutDistanceEstimated({ dayOfWeek: 1, name: 'x' } as ParsedWorkout).from).toBe('none');
  });
});

describe('workoutDistanceRangeMeters: edge cases', () => {
  it('uses both ends of a time range stored on the step', () => {
    expect(workoutDistanceRangeMeters(workout([timed(2400, { durationMaxValue: 3000, targetPaceMinPerKm: 300, targetPaceMaxPerKm: 300 })])))
      .toEqual({ min: 8000, max: 10_000 });
  });

  it('reads a time from the note when the step has none', () => {
    // "70-80 דק׳" priced at the default 5:00–6:00/km.
    expect(workoutDistanceRangeMeters(workout([step({ durationType: 'time', durationValue: undefined, notes: 'אופציה 70-80 דק׳ קל' })])))
      .toEqual({ min: 11_667, max: 16_000 });
  });

  it('prices a recovery at the walking band, not the running one', () => {
    expect(workoutDistanceRangeMeters(workout([timed(90, { type: 'recovery' })]))).toEqual({ min: 167, max: 214 });
  });

  it('uses the caller\'s easy and recovery bands when given', () => {
    const opts = { easyBand: { min: 300, max: 300 }, recoveryBand: { min: 450, max: 450 } };
    expect(workoutDistanceRangeMeters(workout([timed(3600), timed(90, { type: 'rest' })]), opts))
      .toEqual({ min: 12_200, max: 12_200 });
  });

  it('treats a one-sided pace as that single pace', () => {
    expect(workoutDistanceRangeMeters(workout([timed(1650, { targetPaceMaxPerKm: 330 })]))).toEqual({ min: 5000, max: 5000 });
    expect(workoutDistanceRangeMeters(workout([timed(1650, { targetPaceMinPerKm: 330 })]))).toEqual({ min: 5000, max: 5000 });
  });

  it('credits an open warmup only when asked to', () => {
    const w = workout([step({ durationType: 'open', type: 'warmup' })]);
    expect(workoutDistanceRangeMeters(w)).toEqual({ min: 0, max: 0 });
    expect(workoutDistanceRangeMeters(w, { assumeOpenBlocks: true })).toEqual({ min: 1500, max: 2500 });
  });

  it('keeps min ≤ max when the coach range arrives reversed', () => {
    expect(workoutDistanceRangeMeters(workout([], { distanceMinKm: 11, distanceMaxKm: 9 }))).toEqual({ min: 9000, max: 11_000 });
  });
});

describe('workoutDistanceMeters', () => {
  it('rounds the midpoint of a derived range', () => {
    // 10,909..12,414 → 11,661.5 → 11,662.
    expect(workoutDistanceMeters(workout([timed(3600, { notes: '4:50-5:30' })]))).toBe(11_662);
  });

  it('is zero when nothing is known', () => {
    expect(workoutDistanceMeters(workout([]))).toBe(0);
  });
});

describe('planEstimateOptions (re-exported)', () => {
  it('derives the week\'s easy band from its slowest prescribed pace, widened to 40 s', () => {
    const week = [workout([step({ targetPaceMinPerKm: 240, targetPaceMaxPerKm: 250 })]), workout([step({ targetPaceMinPerKm: 300 })])];
    expect(planEstimateOptions(week)).toEqual({ easyBand: { min: 300, max: 340 } });
  });

  it('returns the base options untouched when no pace is prescribed', () => {
    const base = { assumeOpenBlocks: true };
    expect(planEstimateOptions([workout([timed(600)])], base)).toBe(base);
  });

  it('reads a max-only pace as that single pace, like stepPaceBand does', () => {
    expect(planEstimateOptions([workout([step({ targetPaceMaxPerKm: 330 })])])).toEqual({ easyBand: { min: 330, max: 370 } });
  });
});

describe('totalDistanceMeters', () => {
  it('prices an unpaced run at the week\'s own easy band', () => {
    const week = [
      workout([step({ durationValue: 5000, targetPaceMinPerKm: 290, targetPaceMaxPerKm: 330 })]),
      workout([timed(3600)]),
    ];
    // Alone, 60 min unpaced is 10–12 km (mid 11,000); in this week it is 10,909–12,414.
    expect(workoutDistanceMeters(week[1])).toBe(11_000);
    expect(totalDistanceMeters(week)).toBe(5000 + 11_662);
  });

  it('keeps the caller\'s other options', () => {
    expect(totalDistanceMeters([workout([step({ durationType: 'open', type: 'cooldown' })])], { assumeOpenBlocks: true })).toBe(2000);
  });

  it('tunes from a max-only pace too', () => {
    // Band 330–370: 3600/370..3600/330 km = 9,730..10,909 → 10,320.
    const week = [workout([step({ durationValue: 5000, targetPaceMaxPerKm: 330 })]), workout([timed(3600)])];
    expect(totalDistanceMeters(week)).toBe(5000 + 10_320);
  });
});
