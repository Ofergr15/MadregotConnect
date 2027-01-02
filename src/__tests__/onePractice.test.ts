/** A warm-up, a race and a cool-down of one day are ONE workout (Ofer, 2.1.2027): in what is read, and in a draft that was saved in three. */
import { describe, expect, it } from 'vitest';
import type { ParsedWorkout } from '@/lib/ai/types';
import { WORKOUT_PARSER_SYSTEM_PROMPT } from '@/lib/ai/prompt';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { onePractice, onePracticeRow, onePracticeWeek } from '@/lib/plans/one-practice';
import { matchActivityParts } from '@/lib/plans/activity-matcher';
import { convertToGarminWorkout } from '@/lib/garmin/converter';

const w = (o: Partial<ParsedWorkout>): ParsedWorkout => ({ dayOfWeek: 5, name: 'שישי', steps: [], ...o }) as ParsedWorkout;
/** As the draft of the week of 3.1 holds it. */
const friday = (): ParsedWorkout[] => normalizeWorkoutParts({ workouts: [
  w({ partIndex: 1, partKind: 'warmup', distanceMinKm: 12, distanceMaxKm: 15, steps: [{ order: 1, type: 'warmup', durationType: 'open', targetType: 'no_target', notes: 'חימום קצר' }] }),
  w({ name: 'שישי - מרתון טבריה 10 ק״מ', partIndex: 2, partKind: 'test', steps: [{ order: 1, type: 'interval', durationType: 'distance', durationValue: 10000, targetType: 'no_target', notes: 'מרתון טבריה – 10 ק״מ' }] }),
  w({ name: 'שישי - שחרור', partIndex: 3, partKind: 'main', steps: [{ order: 1, type: 'active', durationType: 'open', targetType: 'no_target', notes: 'שחרור עצמאי' }] }),
] }).workouts;
const easy = (dayOfWeek: number) => normalizeWorkoutParts({ workouts: [w({ dayOfWeek, name: 'קל', steps: [{ order: 1, type: 'active', durationType: 'open', targetType: 'no_target' }] })] }).workouts[0];

describe('a practice cut in parts is one workout', () => {
  it('a race day: a warm-up to the button, 10 km, a cool-down to the button, and the km of the day', () => {
    const [one, ...more] = normalizeWorkoutParts({ workouts: onePractice(friday()) }).workouts;
    expect(more).toEqual([]);
    expect(one).toMatchObject({ name: 'שישי - מרתון טבריה 10 ק״מ', partKind: 'single', partCount: 1, workoutKey: 'day-5-part-1-single', distanceMinKm: 12, distanceMaxKm: 15, expectedDistanceM: 13500 });
    expect(one.steps.map((s) => [s.order, s.type, s.durationType, s.durationValue ?? null])).toEqual([[1, 'warmup', 'open', null], [2, 'interval', 'distance', 10000], [3, 'cooldown', 'open', null]]);
    const watch = convertToGarminWorkout(one, {}, {}) as unknown as { workoutSegments: Array<{ workoutSteps: Array<{ endCondition: { conditionTypeKey: string } }> }> };
    expect(watch.workoutSegments[0].workoutSteps.map((s) => s.endCondition.conditionTypeKey)).toEqual(['lap.button', 'distance', 'lap.button']);
  });

  it('a run is the day\'s workout, recorded whole or only the race', () => {
    const week = normalizeWorkoutParts({ workouts: onePractice(friday()) }).workouts;
    for (const km of [12, 13.5, 15, 10]) {
      const matches = matchActivityParts([{ id: 'run', start_time: '2027-01-08T07:00:00', distance: km * 1000, duration: km * 270, activity_name: 'Tiberias' }] as never, week);
      expect(JSON.stringify(matches), `${km} km`).toContain('day-5-part-1-single');
    }
  });

  it('the other days, and a day of two workouts, are the very same', () => {
    const two = normalizeWorkoutParts({ workouts: [w({ name: 'אינטרוולים - בוקר', partKind: 'morning', steps: friday()[1].steps }), w({ name: 'קל - ערב', partKind: 'evening', steps: friday()[2].steps })] }).workouts;
    const mains = normalizeWorkoutParts({ workouts: [w({ name: 'א', partKind: 'main', steps: friday()[1].steps }), w({ name: 'ב', partKind: 'main', steps: friday()[1].steps })] }).workouts;
    for (const week of [[easy(0), ...two], [easy(0), ...mains], [easy(0)]]) expect(onePractice(week)).toBe(week);
    const week = [easy(0), ...friday(), easy(6)];
    const now = onePractice(week);
    expect(now.map((x) => x.dayOfWeek)).toEqual([0, 5, 6]);
    expect([now[0], now[2]]).toEqual([week[0], week[4]]);
    expect(onePractice(now)).toBe(now);
  });

  it('a day that went out in parts stays: runs and watches point at its parts', () => {
    const body = { workouts: friday() };
    expect(onePracticeWeek(body, { workouts: friday() })).toBe(body);
    expect(onePracticeWeek(body, { workouts: [easy(5)] }).workouts).toHaveLength(1);
    expect(onePracticeWeek(body, null).workouts).toHaveLength(1);
  });

  it('the website\'s draft, a list for each pack', () => {
    const row = { group1: { workouts: friday() }, group2: { workouts: friday() }, group3: { workouts: [easy(5)] }, dateRange: null };
    const now = onePracticeRow(row);
    expect([now.group1, now.group2, now.group3].map((g) => g.workouts.length)).toEqual([1, 1, 1]);
    expect(now.dateRange).toBeNull();
    expect(onePracticeRow(now)).toBe(now);
    for (const none of [null, undefined, {}]) expect(onePracticeRow(none)).toBe(none);
  });

  it('each part with its own km: the day is their sum', () => {
    const [a, b, c] = friday();
    const [one] = onePractice([{ ...a, distanceMinKm: 2, distanceMaxKm: 3 }, b, { ...c, distanceMinKm: 1, distanceMaxKm: 2 }]);
    expect([one.distanceMinKm, one.distanceMaxKm]).toEqual([13, 15]);
  });

  it('a repair keeps pointing at its step', () => {
    const [a, b, c] = friday();
    const fix = { code: 'timeRange' as const, stepPath: [0], fromSec: 1, toSec: { min: 1, max: 2 } };
    expect(onePractice([a, { ...b, autoFixes: [fix] }, c])[0].autoFixes).toEqual([{ ...fix, stepPath: [1] }]);
  });

  it('the reader is not told to cut a race day', () => {
    expect(WORKOUT_PARSER_SYSTEM_PROMPT).not.toMatch(/partKind "(?:warmup|test|main)"/);
    expect(WORKOUT_PARSER_SYSTEM_PROMPT).toContain('are ONE workout, recorded in one go');
  });
});
