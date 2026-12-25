import { describe, expect, it } from 'vitest';
import type { ParsedWorkout } from '@/lib/ai/types';
import { changedDays, sameVersions, versionsOf, weekVersionOf, workoutVersion } from '@/lib/plan-builder/week-version';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';

/** Which workout a screen saw, and which days changed since (lib/plan-builder/week-version.ts). */

const step = (sec: number, metres = 1000) => ({ order: 1, type: 'active', durationType: 'distance', durationValue: metres, targetType: 'pace', targetPaceMinPerKm: sec, targetPaceMaxPerKm: sec + 10 });
const w = (dayOfWeek: number, over: object = {}) => ({ dayOfWeek, name: 'Tempo', description: 'slowly', steps: [step(300)], ...over }) as unknown as ParsedWorkout;
const ALL = new Set([0, 1, 2, 3, 4, 5, 6]);

describe('the version of a workout', () => {
  it.each([
    ['name', { name: 'Easy' }], ['note', { description: 'fast' }], ['no note', { description: undefined }], ['a pace', { steps: [step(290)] }],
    ['a distance', { steps: [step(300, 2000)] }], ['one more step', { steps: [step(300), step(300)] }], ['km', { distanceMinKm: 8 }],
    ['the title', { workoutName: '3 x 1000' }], ['optional', { optional: true }],
  ])('another %s is another version', (_what, over) => {
    expect(workoutVersion(w(2, over))).not.toBe(workoutVersion(w(2)));
  });

  it('is short, and the same whatever the order of the keys (jsonb does not keep it)', () => {
    const a = w(2), b = Object.fromEntries(Object.entries(a).reverse()) as unknown as ParsedWorkout;
    expect(workoutVersion(b)).toBe(workoutVersion(a));
    expect(workoutVersion(a)).toMatch(/^[0-9a-f]{12}$/);
  });

  it('storing a week does not change it, and neither does a change on another day', () => {
    const stored = (all: ParsedWorkout[]) => JSON.parse(JSON.stringify(normalizeParsedWorkouts({ workouts: all }))).workouts as ParsedWorkout[];
    expect(weekVersionOf(stored([w(2), w(4)]))).toBe(weekVersionOf([w(2), w(4)]));
    expect(workoutVersion(stored([w(2), w(4, { steps: [step(420, 9000)] })])[0])).toBe(workoutVersion(w(2)));
  });

  it('two lists of a day are the same in any order, and not with one missing or doubled', () => {
    const [a, b] = versionsOf([w(2), w(2, { name: 'Easy' })]);
    expect(sameVersions([a, b], [b, a])).toBe(true);
    expect(sameVersions([a], [a, b])).toBe(false);
    expect(sameVersions([a, a], [a])).toBe(false);
    expect(sameVersions([], [])).toBe(true);
    expect(sameVersions([], [a])).toBe(false);
  });
});

describe('the days that changed since the screen read them', () => {
  const seen = weekVersionOf([w(1), w(2), w(4)]);
  const copy = [w(2, { name: 'copy' }), w(5, { name: 'copy' })];

  it('none when the week is as it was, in any order', () => {
    expect(changedDays(seen, [w(4), w(2), w(1)], copy, ALL)).toEqual([]);
    expect(changedDays('', [], copy, ALL)).toEqual([]);
  });
  it('the same name with other steps, a day that was added, and one that is gone', () => {
    expect(changedDays(seen, [w(1), w(2, { steps: [step(280)] }), w(4)], copy, ALL)).toEqual([2]);
    expect(changedDays(seen, [w(1), w(2), w(4), w(6)], copy, ALL)).toEqual([6]);
    expect(changedDays(seen, [w(1), w(4)], copy, ALL)).toEqual([2]);
    // Gone, and the save has nothing for that day either: it stays gone, so nothing is written over.
    expect(changedDays(seen, [w(1), w(2)], copy, ALL)).toEqual([]);
    expect(changedDays('', [w(3)], copy, ALL)).toEqual([3]);
  });
  it('a second workout on a day counts', () => {
    expect(changedDays(seen, [w(1), w(2), w(2, { name: 'evening' }), w(4)], copy, ALL)).toEqual([2]);
  });
  it('a day that is not written does not', () => {
    expect(changedDays(seen, [w(1, { name: 'x' }), w(2), w(4)], copy, new Set([2, 3, 4, 5, 6]))).toEqual([]);
  });
  it('a day that already holds what is being saved is the same save, sent again', () => {
    expect(changedDays(seen, [w(1), copy[0], w(4)], copy, ALL)).toEqual([]);
  });
  it('a text that is no version stops at every day that holds something', () => {
    expect(changedDays('nonsense', [w(2)], copy, ALL)).toEqual([2]);
  });
});
