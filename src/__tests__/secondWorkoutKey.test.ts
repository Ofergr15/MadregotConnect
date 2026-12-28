import { describe, expect, it } from 'vitest';
import type { ParsedWorkout } from '@/lib/ai/types';
import { byPlace } from '@/lib/plans/day-order';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';

/** Item 143: a workout added to a day never changes the key of the one that is there, or a send takes that one for a new workout. */
const saved = (workouts: object[]) => (normalizeParsedWorkouts({ workouts } as never) as unknown as { workouts: ParsedWorkout[] }).workouts;
const run = (more: object) => ({ dayOfWeek: 2, name: 'run', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }], ...more });

describe('the key of the first workout of a day', () => {
  const [first] = saved([run({})]);
  it('stays when an evening one is added after it', () => {
    const day = saved([first, run({ partKind: 'evening', partIndex: 2 })]);
    expect(day[0].workoutKey).toBe(first.workoutKey);
    expect(day[1].workoutKey).not.toBe(first.workoutKey);
  });
  it('stays when a morning one is added that is shown before it: the new one takes the free number, and `dayPlace` says where it stands', () => {
    const morning = run({ partKind: 'morning', partIndex: 2, dayPlace: { day: 2, part: 2, place: 1 } });
    for (const list of [[first, morning], [morning, first]]) {
      const day = saved(list.map((w) => (w === first ? { ...first, dayPlace: { day: 2, part: 1, place: 2 } } : w)));
      expect(day.map((w) => w.workoutKey)).toContain(first.workoutKey);
      expect([...day].sort(byPlace).map((w) => w.partKind)).toEqual(['morning', first.partKind]);
    }
  });
});
