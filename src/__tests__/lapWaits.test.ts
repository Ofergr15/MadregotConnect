import { describe, expect, it } from 'vitest';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { isWhatWasSent } from '@/lib/garmin/watch-text';
import type { GarminWorkoutStep } from '@/lib/garmin/types';
import { bonesOfDelivery, bonesOfWorkout } from '@/lib/groups/watch-bones';
import { markWaits } from '@/lib/plans/lap-waits';
import { packCopies, packWeekForWatch } from '@/lib/plans/pack-copies';
import { serializeWatchWorkout } from '@/lib/watch/serialize';

const step = (type: WorkoutStep['type'], durationType: WorkoutStep['durationType'], durationValue?: number, notes?: string, pace?: number): WorkoutStep => ({
  order: 1, type, durationType, durationValue, notes, targetType: pace ? 'pace' : 'no_target',
  ...(pace ? { targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace, group2Pace: { min: pace + 10, max: pace + 10 }, group3Pace: { min: pace + 20, max: pace + 20 } } : {}),
});
const repeat = (repeatCount: number, repeatSteps: WorkoutStep[]): WorkoutStep => ({ order: 1, type: 'interval', durationType: 'time', targetType: 'no_target', repeatCount, repeatSteps });
const stairs = () => ({ ...step('warmup', 'distance', 2000, '5:00', 300), group2Pace: { min: 300, max: 300 }, group3Pace: { min: 300, max: 300 } });
const strides = (n = 3) => repeat(n, [step('interval', 'time', 20, 'מתגברת'), step('rest', 'time', 40, 'הליכה')]);
const set = () => step('interval', 'distance', 2000, '3:15 (3:25) ((3:35))', 195);
const workout = (steps: WorkoutStep[], dayOfWeek = 2): ParsedWorkout => ({ dayOfWeek, name: 'שלישי', steps: steps.map((s, i) => ({ ...s, order: i + 1 })) });
const tuesday = () => workout([stairs(), step('warmup', 'distance', 3000, '4:40', 280), strides(), set(), step('active', 'distance', 2000, '5:00', 300)]);

const line = (s: GarminWorkoutStep): unknown => (s.workoutSteps ? [s.numberOfIterations, s.workoutSteps.map(line)] : [s.endCondition!.conditionTypeKey, s.endConditionValue ?? null, s.description]);
const lines = (w: ParsedWorkout) => convertToGarminWorkout(w, {}).workoutSegments[0].workoutSteps.map(line);
const forWatch = (w: ParsedWorkout) => packWeekForWatch(packCopies(splitIntoGroups({ workouts: [w] }))!, 'group2')[0];

describe('a club workout waits for the lap button', () => {
  it('at the stairs and after the last stride, and nowhere else', () => {
    const got = lines(forWatch(tuesday()));
    expect(got[0]).toEqual(['lap.button', null, '5:00 · 2 ק״מ, עד לחיצה']);
    expect(got[1]).toEqual(['distance', 3000, expect.stringMatching(/^4:40/)]);
    expect(got.slice(2, 4)).toEqual([
      [2, [['time', 20, 'מתגברת'], ['time', 40, 'הליכה']]],
      ['lap.button', null, 'מתגברת · 20 שנ׳, ואז הליכה עד לחיצה'],
    ]);
    expect(got[4]).toEqual(['distance', 2000, '3:15 (3:25) ((3:35))']);
    expect(got[5]).toEqual(['distance', 2000, expect.stringMatching(/^5:00/)]);
  });

  it('on an Apple watch too', () => {
    const w = serializeWatchWorkout(forWatch(tuesday()));
    expect(w.warmup?.goal).toEqual({ type: 'open' });
    expect(w.blocks.map((b) => [b.iterations, b.steps[0].goal])).toEqual([
      [1, { type: 'distance', meters: 3000 }], [2, { type: 'time', seconds: 20 }], [1, { type: 'open' }],
    ]);
  });

  it('the stored plan and the numbers of the Garmin steps stay whole', () => {
    const w = tuesday(), was = JSON.stringify(w);
    const sent = convertToGarminWorkout(forWatch(w), {});
    expect(JSON.stringify(w)).toBe(was);
    const ids = sent.workoutSegments[0].workoutSteps.flatMap((s) => [s, ...(s.workoutSteps ?? [])]).map((s) => s.stepId);
    expect(ids).toEqual(ids.map((_, i) => i + 1));
  });

  it.each<[string, ParsedWorkout]>([
    ['an easy run', workout([step('active', 'open', undefined, '40-60 דק׳ ריצה קלה')], 0)],
    ['2 km alone', workout([stairs()])],
    ['another warm-up, and a set of 2 km first', workout([step('warmup', 'distance', 3000, '4:40', 280), set()])],
    ['a workout that begins with its set', workout([set(), set()])],
    ['strides that end a run', workout([step('active', 'distance', 8000, 'קל'), strides()])],
    ['strides before the easy end', workout([step('active', 'distance', 8000, 'קל'), strides(), step('active', 'distance', 2000, '5:00', 300)])],
    ['strides with a rest of their own after them', workout([step('warmup', 'distance', 3000, '4:40', 280), strides(), step('rest', 'time', 180, 'מנוחה'), set()])],
    ['repeats that are not strides', workout([step('warmup', 'distance', 3000, '4:40', 280), repeat(5, [step('interval', 'time', 45, 'עליה'), step('rest', 'time', 40, 'הליכה')]), set()])],
  ])('%s is sent as it was', (_n, w) => {
    expect(markWaits([w])[0]).toBe(w);
  });

  it("a trainee's own week is sent as written", () => {
    expect(lines(tuesday())[0]).toEqual(['distance', 2000, '5:00']);
  });

  it('a long steady part after the strides is a set', () => {
    const w = workout([step('warmup', 'distance', 3000, '4:40', 280), strides(4), step('active', 'time', 6000, '4:15', 255)]);
    expect(lines(markWaits([w])[0]).slice(1, 3)).toEqual([[3, expect.anything()], ['lap.button', null, expect.any(String)]]);
  });

  it.each([1, 2])('%d strides', (n) => {
    const w = markWaits([workout([step('warmup', 'distance', 3000, '4:40', 280), strides(n), set()])])[0];
    expect(lines(w).slice(1, -1)).toEqual([...(n === 2 ? [['time', 20, 'מתגברת'], ['time', 40, 'הליכה']] : []), ['lap.button', null, expect.any(String)]]);
  });

  it('what was sent before the rule does not read as edited, and what was sent after it is known', () => {
    const w = forWatch(tuesday());
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify({ ...(b as object), watchText: undefined });
    const before = { ...convertToGarminWorkout(tuesday(), {}, {}), watchText: 3 };
    const plain = markWaits([tuesday()])[0];
    expect(isWhatWasSent((text) => convertToGarminWorkout(plain, {}, { text }), before, same)).toBe(true);
    const now = convertToGarminWorkout(w, {});
    expect(isWhatWasSent((text) => convertToGarminWorkout(w, {}, { text }), { ...now, watchText: 4 }, same)).toBe(true);
    for (const sent of [before, now]) expect(bonesOfWorkout(tuesday())).toContain(bonesOfDelivery(sent));
  });
});
