import { describe, expect, it } from 'vitest';
import { plannedForWeek } from '@/lib/academy/report';
import type { ParsedWorkout } from '@/lib/ai/types';

/** A check of what is so today, not of what should be: one workout per day is kept, the first one listed. */
const run = { dayOfWeek: 2, name: 'Easy 8 km', steps: [{ type: 'run', durationType: 'distance', durationValue: 8000 }] } as unknown as ParsedWorkout;
const strength = { dayOfWeek: 2, name: 'אימון כוח', steps: [] } as unknown as ParsedWorkout;
const names = (w: ParsedWorkout[]) => [...plannedForWeek(w, '2026-12-20').rawByDate.values()].map((x) => x.name);

describe('strength and a run planned on the same day, for grading', () => {
  it('strength listed first: the run of that day is not graded', () => expect(names([strength, run])).toEqual([strength.name]));
  it('the run listed first: the run is graded', () => expect(names([run, strength])).toEqual([run.name]));
});
