import { describe, it, expect } from 'vitest';
import {
  durationRangeFromNotes,
  formatDurationClock,
  formatDurationShort,
  stepDurationSec,
  totalDurationSec,
  workoutDurationRangeSec,
  workoutDurationSec,
} from '@/lib/workout-duration';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';

// Edge cases and the exports `workoutDuration.test.ts` (the real week of
// 2026-09-06) doesn't reach. All data here is synthetic.

function step(over: Partial<WorkoutStep> = {}): WorkoutStep {
  return {
    order: 1,
    type: 'active',
    durationType: 'time',
    durationValue: 600,
    targetType: 'no_target',
    ...over,
  };
}

const open = (notes?: string) => step({ durationType: 'open', durationValue: undefined, notes });

function workout(steps: WorkoutStep[]): ParsedWorkout {
  return { dayOfWeek: 0, name: 'Run', steps } as ParsedWorkout;
}

describe('durationRangeFromNotes', () => {
  it('accepts every dash the coach might type, with or without spaces', () => {
    for (const dash of ['-', '–', '—', ' - ']) {
      expect(durationRangeFromNotes(`40${dash}50 דק׳`)).toEqual({ min: 2400, max: 3000 });
    }
  });

  it('reads English units in any case, but not words that merely start with "min"', () => {
    expect(durationRangeFromNotes('30 Minutes easy')).toEqual({ min: 1800, max: 1800 });
    expect(durationRangeFromNotes('30 MIN')).toEqual({ min: 1800, max: 1800 });
    expect(durationRangeFromNotes('3 minor hills')).toBeNull();
  });

  it('does not read the seconds of a m:ss clock as minutes', () => {
    // "1:30 דק׳" is ninety seconds; it used to come back as half an hour.
    expect(durationRangeFromNotes('מנוחה 1:30 דק׳')).toBeNull();
    expect(durationRangeFromNotes('4:50-5:30 min/km')).toBeNull();
    expect(stepDurationSec(open('1:30 דק׳'))).toBe(0);
  });

  it('does not read the tail of a decimal or of a longer number', () => {
    expect(durationRangeFromNotes('2.5 דק׳')).toBeNull();
    expect(durationRangeFromNotes('1200 min')).toBeNull();
  });

  it('still reads minutes that follow punctuation or a pace', () => {
    expect(durationRangeFromNotes('זמן:45 דק׳')).toEqual({ min: 2700, max: 2700 });
    expect(durationRangeFromNotes('קל.45 דק׳')).toEqual({ min: 2700, max: 2700 });
    expect(durationRangeFromNotes('4:50-5:30, 60 דק׳')).toEqual({ min: 3600, max: 3600 });
  });

  it('is null for empty text and for zero minutes', () => {
    expect(durationRangeFromNotes('')).toBeNull();
    expect(durationRangeFromNotes('0 דק׳')).toBeNull();
  });
});

describe('stepDurationSec', () => {
  it('returns a time step as it is', () => {
    expect(stepDurationSec(step({ durationValue: 90 }))).toBe(90);
  });

  it('takes the midpoint of a range, rounded to a whole second', () => {
    expect(stepDurationSec(step({ durationValue: 2400, durationMaxValue: 3000 }))).toBe(2700);
    expect(stepDurationSec(step({ durationValue: 100, durationMaxValue: 101 }))).toBe(101);
  });

  it('converts a distance step with its pace', () => {
    expect(stepDurationSec(step({
      durationType: 'distance', durationValue: 1000, targetPaceMinPerKm: 240, targetPaceMaxPerKm: 260,
    }))).toBe(250);
  });

  it('totals a repeat block, including its recoveries', () => {
    const block = step({
      repeatCount: 8,
      repeatSteps: [
        step({ type: 'interval', durationValue: 15 }),
        step({ type: 'rest', durationValue: 45 }),
      ],
    });
    expect(stepDurationSec(block)).toBe(480);
  });

  it('is zero for an open step that states nothing', () => {
    expect(stepDurationSec(open())).toBe(0);
  });

  it('prices unpaced distance with the bands it is given, recovery apart from running', () => {
    const opts = { easyBand: { min: 290, max: 330 }, recoveryBand: { min: 480, max: 520 } };
    const km = { durationType: 'distance', durationValue: 1000 } as const;
    expect(stepDurationSec(step(km), opts)).toBe(310);
    expect(stepDurationSec(step({ ...km, type: 'recovery' }), opts)).toBe(500);
    // Without options: 5:00–6:00 running, 7:00–9:00 recovery.
    expect(stepDurationSec(step(km))).toBe(330);
    expect(stepDurationSec(step({ ...km, type: 'recovery' }))).toBe(480);
  });
});

describe('workoutDurationRangeSec / workoutDurationSec', () => {
  it('uses a note range that brackets the stored value, and ignores one that does not', () => {
    expect(workoutDurationRangeSec(workout([step({ durationValue: 2700, notes: '40-50 דק׳' })])))
      .toEqual({ min: 2400, max: 3000 });
    expect(workoutDurationRangeSec(workout([step({ durationValue: 3600, notes: 'כולל 10-20 דק׳ בקצב' })])))
      .toEqual({ min: 3600, max: 3600 });
  });

  it('passes the options through to every step', () => {
    const w = workout([step(), step({ durationType: 'distance', durationValue: 2000 })]);
    const opts = { easyBand: { min: 290, max: 330 } };
    expect(workoutDurationRangeSec(w, opts)).toEqual({ min: 1180, max: 1260 });
    expect(workoutDurationSec(w, opts)).toBe(1220);
  });

  it('is zero for a workout whose steps are missing', () => {
    const w = { dayOfWeek: 0, name: 'Rest' } as ParsedWorkout;
    expect(workoutDurationRangeSec(w)).toEqual({ min: 0, max: 0 });
    expect(workoutDurationSec(w)).toBe(0);
  });
});

describe('totalDurationSec', () => {
  it('is zero for an empty week, and a rest day adds nothing', () => {
    expect(totalDurationSec([])).toBe(0);
    expect(totalDurationSec([workout([step()]), workout([])])).toBe(600);
  });
});

describe('formatDurationShort', () => {
  it('never shows less than a minute for a real duration', () => {
    expect(formatDurationShort(1)).toBe('1m');
    expect(formatDurationShort(29)).toBe('1m');
  });

  it('keeps counting hours past a day', () => {
    expect(formatDurationShort(25 * 3600 + 300)).toBe('25h5m');
  });
});

describe('formatDurationClock', () => {
  it('formats h:mm with padded minutes', () => {
    expect(formatDurationClock(6420)).toBe('1:47');
    expect(formatDurationClock(3000)).toBe('0:50');
    expect(formatDurationClock(3900)).toBe('1:05');
  });

  it('carries into the hour when rounding, and never shows 0:00', () => {
    expect(formatDurationClock(3599)).toBe('1:00');
    expect(formatDurationClock(1)).toBe('0:01');
  });

  it('is empty when there is no time', () => {
    expect(formatDurationClock(0)).toBe('');
    expect(formatDurationClock(-60)).toBe('');
  });
});
