// What a watch shows on a step, on Garmin, on Apple and in the web preview, and that a workout which was sent in the
// words of before is not taken for one a coach changed.
import { describe, expect, it } from 'vitest';
import { parseWorkout } from '@/lib/day-session/model';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { isWhatWasSent, withTextMark, type EarlierWords } from '@/lib/garmin/watch-text';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { suggestedName } from '@/lib/plans/plan-names';
import { previewItems } from '@/lib/plans/watch-preview';
import { withGroupPaces } from '@/lib/plans/watch-paces';
import { sameOnWatch } from '@/lib/watch/changes';
import { serializeWatchWorkout } from '@/lib/watch/serialize';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';

const step = (o: Partial<WorkoutStep>): WorkoutStep => ({ order: 1, type: 'interval', durationType: 'distance', durationValue: 1000, targetType: 'no_target', ...o });
const paced = (min: number, notes?: string, max = min) => step({ targetType: 'pace', targetPaceMinPerKm: min, targetPaceMaxPerKm: max, notes });
const wk = (steps: WorkoutStep[], o: Partial<ParsedWorkout> = {}): ParsedWorkout => ({ dayOfWeek: 2, name: 'שלישי', steps, ...o });
const garmin = (w: ParsedWorkout, text?: EarlierWords) => convertToGarminWorkout(w, {}, { text, note: true });
const shown = (s: WorkoutStep) => {
  const text = garmin(wk([s])).workoutSegments[0].workoutSteps[0].description;
  expect(serializeWatchWorkout(wk([s])).blocks[0].steps[0].displayName ?? undefined).toBe(text);
  expect(previewItems(wk([s]))).toMatchObject([{ text }]);
  return text;
};
const clubWeek = (w: ParsedWorkout) => {
  const packs = splitIntoGroups(normalizeWorkoutParts({ workouts: [w] }));
  return withGroupPaces(packs.group2.workouts, packs)[0];
};

describe('the pace and the note', () => {
  it.each([
    ['a rest in the note', paced(245, 'מנוחה 1:30'), '4:05 מנוחה 1:30'],
    ['the pace from before an edit', paced(195, '3:20 ג׳ל'), '3:15 3:20 ג׳ל'],
    ['a note that says the pace', paced(200, '3:20 (3:30) ((3:40))'), '3:20 (3:30) ((3:40))'],
    ['a note that says the range', paced(280, '4:40 – 5:15 ג׳ל', 315), '4:40 – 5:15 ג׳ל'],
    ['one pace that was read as a small band', paced(240, '4:05 ג׳ל', 250), '4:05 ג׳ל'],
    ['a long time is no pace', paced(280, 'עד 1:40:00'), '4:40 עד 1:40:00'],
    ['no time in the note', paced(200, 'ג׳ל'), '3:20 ג׳ל'],
    ['no pace in numbers', step({ type: 'rest', notes: 'הליכה 1:30' }), 'הליכה 1:30'],
  ])('%s', (_n, s, text) => expect(shown(s)).toBe(text));

  it('a club step where one pack has no pace of its own, and one where all three do', () => {
    const some = clubWeek(wk([step({ targetType: 'pace', targetPaceMinPerKm: 245, targetPaceMaxPerKm: 245, notes: 'מנוחה 1:30', group3Pace: { min: null, max: null } as never })]));
    expect(shown(some.steps[0])).toBe('4:05 מנוחה 1:30');
    const all = clubWeek(wk([step({ targetType: 'pace', targetPaceMinPerKm: 245, targetPaceMaxPerKm: 245, notes: 'מנוחה 1:30', group2Pace: { min: 255, max: 255 }, group3Pace: { min: 265, max: 265 } })]));
    expect(shown(all.steps[0])).toBe('4:05 (4:15) ((4:25)) מנוחה 1:30');
  });
});

describe('a note that begins with a time stays whole', () => {
  it.each(['2:00 ג׳וג', '3:00 בין החזרות', '2:30 ל-500', '6:30 בבוקר', '2:00 מנוחה', '3:20 (3:30) ((3:40)) ג׳ל', '3:20-3:25, מנוחה 1:30', '2:40:00 לכל היותר'])('%s', (notes) => {
    expect(shown(paced(245, notes))).toBe(`4:05 ${notes}`);
    const groupPaces: WorkoutStep['groupPaces'] = [{ min: 245, max: 245 }, { min: 255, max: 255 }, { min: 265, max: 265 }];
    expect(shown({ ...paced(245, notes), groupPaces })).toBe(`4:05 (4:15) ((4:25)) ${notes}`);
  });
  it("in a club week only the runner's own pace is taken out of it, and only where it is theirs", () => {
    const notes = '4:05, 3:30 בסוף';
    const groupPaces: WorkoutStep['groupPaces'] = [{ min: 245, max: 245 }, { min: 255, max: 255 }, { min: 265, max: 265 }];
    expect(shown({ ...paced(245, notes), groupPaces })).toBe('4:05 (4:15) ((4:25)) 3:30 בסוף');
    expect(shown({ ...paced(255, notes), groupPaces })).toBe(`4:05 (4:15) ((4:25)) ${notes}`);
  });
});

describe('an effort with no pace', () => {
  it.each([
    ['tempo', step({ targetZone: 'tempo' }), 'טמפו'],
    ['threshold', step({ targetZone: 'threshold' }), 'סף'],
    ['beside a note that does not say it', step({ targetZone: 'threshold', notes: 'ג׳ל' }), 'סף ג׳ל'],
    ['not beside a note, where the zone was not typed', step({ targetType: 'pace', targetZone: 'threshold', notes: 'ג׳ל' }), 'ג׳ל'],
    ['easy', step({ targetZone: 'easy' }), undefined],
    ['interval', step({ targetZone: 'interval' }), undefined],
    ['sprint', step({ targetZone: 'sprint' }), undefined],
    ['the note alone, when it says it', step({ targetZone: 'easy', notes: 'ריצה קלה' }), 'ריצה קלה'],
    ['not beside a pace in the note', step({ type: 'active', targetZone: 'easy', notes: '60-80 דקות 4:40-5:15' }), '60-80 דקות 4:40-5:15'],
    ['not beside its own pace', { ...paced(245), targetZone: 'tempo' }, '4:05'],
    ['a zone nobody set paces for', step({ targetType: 'pace', targetZone: 'marathon_pace' }), 'קצב מרתון'],
    ['not on a rest', step({ type: 'rest', targetZone: 'easy' }), undefined],
    ['a word we do not know', step({ targetZone: 'z9' }), undefined],
  ])('%s', (_n, s, text) => expect(shown(s)).toBe(text));

  it('as a coach writes it in a one-day session', () => {
    const steps = parseWorkout('2 ק״מ חימום, 3x2000 טמפו מנוחה 2 דק׳, 5 ק״מ קצב מרתון').steps;
    const texts = previewItems(wk(steps)).map((i) => ('repeat' in i ? i.lines.map((l) => l.text) : i.text));
    expect(texts).toEqual([undefined, ['טמפו', undefined], 'קצב מרתון']);
  });

  const words = (steps: WorkoutStep[]) => JSON.stringify(previewItems(wk(steps))).match(/קל|טמפו|סף|מרתון|אינטרוול|ספרינט/g) ?? [];
  it.each(['5 ק״מ חזק', '6x1000', '4x20 שנ׳ מתגברת', '5 ק״מ חצי מרתון', '5 ק״מ קצב חצי-מרתון', '5 ק״מ בקצב חצי המרתון'])('nothing the coach did not write: %s', (text) => {
    const { steps } = parseWorkout(text);
    expect(steps.length).toBeGreaterThan(0);
    expect(words(steps)).toEqual([]);
  });
  it('words that were not read as an effort are told to the coach', () => {
    expect(parseWorkout('5 ק״מ חצי מרתון').unknown.join(' ')).toContain('חצי מרתון');
  });
});

describe('a time written as a range', () => {
  const timed = (o: Partial<WorkoutStep>) => step({ type: 'active', durationType: 'time', durationValue: 3000, durationMaxValue: 4200, ...o });
  it.each([
    ['alone', timed({}), 'עד 70 דק׳'],
    ['after the pace and the note', timed({ targetType: 'pace', targetPaceMinPerKm: 280, targetPaceMaxPerKm: 315, notes: 'ג׳ל' }), '4:40-5:15 ג׳ל עד 70 דק׳'],
    ['not twice', timed({ notes: '50-70 דק׳ קל' }), '50-70 דק׳ קל'],
    ['seconds', timed({ durationValue: 60, durationMaxValue: 90 }), 'עד 90 שנ׳'],
    ['one time', timed({ durationMaxValue: undefined }), undefined],
    ['a far end that is not further', timed({ durationMaxValue: 3000 }), undefined],
  ])('%s', (_n, s, text) => expect(shown(s)).toBe(text));

  it('as a coach writes it in a one-day session', () => {
    expect(shown(parseWorkout('50-70 דק׳ 4:40 - 5:15').steps[0])).toBe('4:40-5:15 עד 70 דק׳');
  });
});

describe("the coach's note on the workout", () => {
  const noted = wk([paced(245)], { description: ' נפגשים ליד המים\nמנוחה בהליכה ' });
  it('is in the workout notes on both watches', () => {
    expect(garmin(noted).description).toBe('נפגשים ליד המים\nמנוחה בהליכה');
    expect(serializeWatchWorkout(noted).notes).toBe('נפגשים ליד המים\nמנוחה בהליכה');
  });
  it('is not on Garmin when it was not asked for (the club week), and Apple has it as before', () => {
    expect(convertToGarminWorkout(noted, {}).description).toBe('Added by Madregot app');
    expect(serializeWatchWorkout(noted).notes).toBe('נפגשים ליד המים\nמנוחה בהליכה');
  });
  it('with none, or a blank one, our own line stays; a very long one is cut', () => {
    expect(garmin(wk([paced(245)])).description).toBe('Added by Madregot app');
    expect(garmin(wk([paced(245)], { description: '  ' })).description).toBe('Added by Madregot app');
    expect(garmin(wk([paced(245)], { description: 'א'.repeat(3000) })).description).toHaveLength(1000);
  });
});

describe('the name on the watch', () => {
  it.each([['the approved one', 'אלפים בפארק', 'אלפים בפארק'], ["the plan's own", undefined, 'שלישי'], ['a blank one is none', ' ', 'שלישי']])('%s', (_n, workoutName, name) => {
    const w = wk([paced(245)], { workoutName });
    expect(garmin(w).workoutName).toBe(name);
    expect(serializeWatchWorkout(w).name).toBe(name);
  });
  it('an approved name with a number holds only while the steps say it', () => {
    const reps = (n: number) => wk([step({ durationType: 'open', durationValue: undefined, repeatCount: n, repeatSteps: [{ ...paced(245), durationValue: 1600 }, step({ type: 'rest', durationType: 'time', durationValue: 90 })] })], { workoutName: '10 × 1600' });
    const names = (w: ParsedWorkout) => [garmin(w).workoutName, serializeWatchWorkout(w).name];
    const approved = suggestedName(reps(10));
    expect(approved).toMatch(/10.*1,?600|10.*1\.6/);
    expect(names({ ...reps(10), workoutName: approved })).toEqual([approved, approved]);
    expect(names({ ...reps(8), workoutName: approved })).toEqual(['שלישי', 'שלישי']);
    expect(names(reps(8))).toEqual(['שלישי', 'שלישי']);
  });
});

describe('a workout sent in the words of before', () => {
  const same = (w: ParsedWorkout, sent: unknown) => isWhatWasSent((text) => garmin(w, text), sent, sameOnWatch);
  const week = wk([paced(245, 'מנוחה 1:30')], { description: 'נפגשים ליד המים', workoutName: '1 × 1000' });
  it('is no change while nobody touched it', () => {
    expect(garmin(week)).not.toEqual(garmin(week, 'before'));
    expect(same(week, garmin(week, 'before'))).toBe(true);
    expect(same(week, withTextMark(garmin(week)))).toBe(true);
  });
  it('is one once a coach edits it', () => {
    expect(same(wk([{ ...week.steps[0], durationValue: 800 }], { description: week.description, workoutName: week.workoutName }), garmin(week, 'before'))).toBe(false);
    expect(same({ ...week, description: 'נפגשים בשער' }, withTextMark(garmin(week)))).toBe(false);
  });
  it('and a workout sent in the new words is compared in them alone', () => {
    // In the words of before the note hid the new pace, so the edit was not seen.
    const [was, now] = [wk([paced(200, '3:20')]), wk([paced(195, '3:20')])];
    expect(same(now, withTextMark(garmin(was)))).toBe(false);
  });
});
