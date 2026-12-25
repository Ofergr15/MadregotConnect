import { describe, expect, it } from 'vitest';
import { splitIntoGroups, mergeGroupsToUnified } from '@/lib/ai/splitGroups';
import type { ParsedWorkout } from '@/lib/ai/types';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { stripAnnotations } from '@/lib/plan-builder/provenance';
import { diffPlans } from '@/lib/plan-builder/diff';
import { weekVersionOf, withoutMarks } from '@/lib/plan-builder/week-version';
import { isMarkedWorkout, presetMark } from '@/lib/plans/marked-workout';
import { carryMark } from '@/lib/plans/carry-mark';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { remapForAthlete } from '@/lib/plans/push-selection';
import { copyWorkout } from '@/lib/academy/coach-tools';

/** The coach's mark on a workout (item 159). Synthetic weeks only. */
const run = (dayOfWeek: number, name: string, m = 8000, over: Partial<ParsedWorkout> = {}): ParsedWorkout => ({
  dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: m, targetType: 'no_target' }], ...over,
} as ParsedWorkout);
const week = (...workouts: ParsedWorkout[]) => ({ workouts });
const marks = (w: { workouts: ParsedWorkout[] }) => w.workouts.map((x) => x.important);

describe('a page that does not know the mark saves the week', () => {
  const stored = week(run(2, 'אינטרוולים', 10000, { important: true }), run(3, 'ריצה קלה', 8000, { important: false }));
  it('as it is, with other steps, or under another name of the same kind: it stays', () => {
    expect(marks(carryMark(stored, week(run(2, 'אינטרוולים', 10000), run(3, 'ריצה קלה'))))).toEqual([true, false]);
    expect(marks(carryMark(stored, week(run(2, 'אינטרוולים', 12000), run(3, 'ריצה קלה', 9000))))).toEqual([true, false]);
    expect(marks(carryMark(stored, week(run(2, 'אינטרוולים בעלייה', 12000))))).toEqual([true]);
  });
  it('moved to another day, or with a part added before it: it goes along', () => {
    expect(marks(carryMark(stored, week(run(3, 'ריצה קלה'), run(4, 'אינטרוולים', 10000))))).toEqual([false, true]);
    expect(marks(carryMark(stored, week(run(2, 'חימום', 2000), run(2, 'אינטרוולים', 10000))))).toEqual([undefined, true]);
  });
  it('another workout in its place is a new one', () => {
    expect(marks(carryMark(stored, week(run(2, 'ריצה קלה', 6000))))).toEqual([undefined]);
  });
  it('the three packs, from one list or from three', () => {
    const three = splitIntoGroups(stored);
    const bare = splitIntoGroups(week(run(2, 'אינטרוולים', 10000), run(3, 'ריצה קלה')));
    for (const was of [stored, three]) {
      const out = carryMark(was, bare);
      expect([out.group1, out.group2, out.group3].map(marks)).toEqual([[true, false], [true, false], [true, false]]);
    }
    expect(marks(carryMark(three, week(run(2, 'אינטרוולים', 10000))))).toEqual([true]);
  });
  it('a page that knows it decides, also to take it off; and with no marks the very same week goes on', () => {
    expect(marks(carryMark(stored, week(run(2, 'אינטרוולים', 10000, { important: false }))))).toEqual([false]);
    const plain = week(run(2, 'אינטרוולים'));
    expect(carryMark(plain, plain)).toBe(plain);
    expect(carryMark(null, plain)).toBe(plain);
  });
});

describe('the mark survives', () => {
  const marked = week(run(2, 'אינטרוולים', 10000, { important: true }));
  it.each<[string, () => ParsedWorkout[]]>([
    ['normalizing', () => normalizeParsedWorkouts(marked).workouts],
    ['the split into packs and back', () => mergeGroupsToUnified(splitIntoGroups(marked)).workouts],
    ['the reader\'s notes taken off', () => stripAnnotations(marked).workouts],
    ['a move for one runner', () => remapForAthlete(normalizeParsedWorkouts(marked).workouts, { 'day-2-part-1-single': 4 })],
    ['a copy to a trainee, with paces and without', () => [320, null].map((targetThresholdSec) => copyWorkout({ workout: marked.workouts[0], targetThresholdSec, sourceThresholdSec: 300 } as never).workout)],
  ])('%s', (_what, out) => {
    expect(out().length).toBeGreaterThan(0);
    for (const w of out()) expect(isMarkedWorkout(w)).toBe(true);
  });
  it('is part of the week\'s version, and no change of the workout: no message, same watch workout', () => {
    const plain = week(run(2, 'אינטרוולים', 10000));
    expect(weekVersionOf(marked.workouts)).not.toBe(weekVersionOf(plain.workouts));
    expect(withoutMarks(weekVersionOf(marked.workouts))).toBe(weekVersionOf(plain.workouts));
    expect(diffPlans(plain, marked)).toEqual([]);
    expect(convertToGarminWorkout(marked.workouts[0], undefined as never)).toEqual(convertToGarminWorkout(plain.workouts[0], undefined as never));
  });
});

describe('what an editor sets on a new workout', () => {
  const reps = { order: 1, type: 'interval', durationType: 'distance', durationValue: 1000, repeatCount: 8, targetType: 'pace', repeatSteps: [{ order: 1, type: 'interval', durationType: 'distance', durationValue: 1000, targetType: 'pace', targetPaceMinPerKm: 220, targetPaceMaxPerKm: 220 }] };
  it.each<[string, ParsedWorkout, boolean]>([
    ['intervals', run(2, 'יום שלישי', 0, { steps: [reps] as never }), true],
    ['tempo', run(2, 'טמפו'), true],
    ['race pace', run(2, 'יום שלישי', 0, { steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 10000, targetType: 'pace', targetZone: 'marathon_pace' }] as never }), true],
    ['easy', run(3, 'ריצה קלה'), false],
    ['long', run(5, 'ריצה ארוכה', 26000), false],
    ['long by its length', run(5, 'יום שישי', 26000), false],
    ['rest', { dayOfWeek: 6, name: 'מנוחה', steps: [] }, false],
    ['strength', run(1, 'כוח', 0, { steps: [reps] as never }), false],
  ])('%s', (_what, workout, on) => { expect(presetMark(workout)).toBe(on); });
  it('an easy run that is run together: on', () => { expect(presetMark(run(3, 'ריצה קלה'), { together: true })).toBe(true); });
});
