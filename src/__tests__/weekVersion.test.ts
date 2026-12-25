import { describe, expect, it } from 'vitest';
import type { ParsedWorkout } from '@/lib/ai/types';
import { changedDays, isWeekVersion, joinDraft, sameVersions, versionsOf, weekVersionOf, withoutCleared, withoutMarks, workoutVersion } from '@/lib/plan-builder/week-version';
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

describe('the coach\'s mark in it', () => {
  const on = { important: true }, off = { important: false }, edited = { description: 'edited' };
  it('a week with no mark keeps the version it had; marked, and marked "no", are two more; without the marks they are one', () => {
    const all = [w(2), w(2, on), w(2, off)].map((x) => weekVersionOf([x, w(4)]));
    expect(new Set(all).size).toBe(3);
    expect(all.every(isWeekVersion)).toBe(true);
    expect(all.map(withoutMarks)).toEqual(Array(3).fill(all[0]));
  });
  // [what, the day a page saw, the day now, what the page writes, is it stopped]
  it.each<[string, object[], object[], object[], boolean]>([
    ['the page says "no" over another coach\'s mark', [{}], [on], [off], true],
    ['it writes the workout with no mark at all', [{}], [on], [{}], true],
    ['the same with the workout edited', [{}], [on], [{ ...edited, ...off }], true],
    ['it takes the marked workout out', [{}], [on], [], true],
    ['it marks the other workout of the day', [{}, { name: 'B' }], [on, { name: 'B' }], [off, { name: 'B', ...on }], true],
    ['it edits it with "no" and marks the other one', [{}, { name: 'B' }], [on, { name: 'B' }], [{ ...edited, ...off }, { name: 'B', ...on }], true],
    ['it edits both, and one of them has no mark', [{}, { name: 'B' }], [on, { name: 'B' }], [edited, { name: 'B2', ...on }], true],
    ['it edits both, and both have it', [{}, { name: 'B' }], [on, { name: 'B', ...on }], [{ ...edited, ...on }, { name: 'B2', ...on }], false],
    ['it edits it with the mark, and the other one is as it was', [{}, { name: 'B' }], [on, { name: 'B' }], [{ ...edited, ...on }, { name: 'B' }], false],
    ['it has that mark too', [{}], [on], [on], false],
    ['it edits the workout and has the mark', [{}], [on], [{ ...edited, ...on }], false],
    ['the workout itself was changed too', [{}], [{ ...edited, ...on }], [{ description: 'mine', ...on }], true],
    ['nobody marked since; the page changes its own mark', [on], [on], [off], false],
    ['its own mark changed, the other\'s new one kept', [off, { name: 'B' }], [off, { name: 'B', ...on }], [on, { name: 'B', ...on }], false],
  ])('%s', (_what, saw, now, writes, stopped) => {
    const day = (list: object[]) => list.map((x) => w(2, x));
    expect(changedDays(weekVersionOf(day(saw)), day(now), day(writes), ALL)).toEqual(stopped ? [2] : []);
  });
  it('a draft that got the mark from the week and nothing else did not touch the day: it is taken as it is now', () => {
    const seen = weekVersionOf([w(2)]);
    expect(joinDraft(seen, [w(2, { ...edited, ...on })], [w(2, on)])).toEqual({ kept: [2], changed: [] });
    expect(joinDraft(seen, [w(2, on)], [w(2)])).toEqual({ kept: [2], changed: [] });
    expect(joinDraft(seen, [w(2, on)], [w(2, off)])).toEqual({ kept: [], changed: [2] });
  });
  it('a week cleared after it was taken back, sent again with a mark: the day is gone because somebody took it out', () => {
    const seen = weekVersionOf([w(2)]);
    expect(withoutCleared(seen, [], [{ week: seen, since: [weekVersionOf([w(2, on)])] }])).toBe(seen);
  });
});
