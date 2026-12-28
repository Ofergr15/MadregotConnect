import { describe, expect, it } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { WorkoutStep } from '@/lib/ai/types';
import { workoutSummary, workoutTitle } from '@/lib/day-session/workout';
import { laddersToRead } from '@/lib/plans/workout-shape';
import {
  foldedLine, lineWords, mergedSteps, metresText, readFrame, readHeadline, readTitle, rowLength, sessionLine, stepLength, timeText, toLineStep, workoutLine, type LineStep,
} from '@/lib/plans/workout-line';

// The same five workouts as the app's ios/MadregotTests/WorkoutLineTests.swift, with the same words.

const wordsOf = (m: typeof he) => lineWords(
  (k, v) => (m.workoutEditor as unknown as Record<string, string>)[k].replace('{p}', v?.p ?? ''),
  { km: m.common.km, m: m.common.meters, sec: m.common.seconds, min: m.common.minutes },
);
const HE = wordsOf(he);
const plain = (s: string) => s.replace(/[\u2066-\u2069]/g, '');
const line = (s: LineStep, pace = false) => plain(workoutLine(s, HE, { pace }));

const step = (o: Partial<WorkoutStep>): WorkoutStep => ({ order: 1, type: 'interval', durationType: 'distance', targetType: 'no_target', ...o });
const time = (sec: number, o: Partial<WorkoutStep> = {}) => step({ durationType: 'time', durationValue: sec, ...o });
const at = (pace: number, o: Partial<WorkoutStep> = {}) => ({ targetType: 'pace' as const, targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace, ...o });

const warm = step({ type: 'warmup', durationValue: 2000 });
const fartlek = step({ repeatCount: 10, repeatSteps: [time(45), time(120, { type: 'recovery' })] });
const thousands = step({ repeatCount: 6, repeatSteps: [step({ durationValue: 1000, ...at(260) }), time(90, { type: 'rest' })] });
const easy = time(2400, { type: 'active', durationMaxValue: 3000 });
const rising = [260, 250, 240].map((p) => step({ durationValue: 1000, ...at(p) }));

describe('the five workouts', () => {
  it('without paces', () => {
    expect([warm, fartlek, thousands, easy].map((s) => line(toLineStep(s))))
      .toEqual(['חימום 2 ק״מ', '10 × (45 שנ׳ + התאוששות 2 דק׳)', '6 × (1 ק״מ + מנוחה 1:30 דק׳)', 'ריצה 40–50 דק׳']);
  });
  it('with paces', () => {
    expect(line(toLineStep(thousands), true)).toBe('6 × (1 ק״מ 4:20 לק״מ + מנוחה 1:30 דק׳)');
  });
  it('three reps at three paces are never "3 ×"', () => {
    const said = '1 ק״מ 4:20 לק״מ · 1 ק״מ 4:10 לק״מ · 1 ק״מ 4:00 לק״מ';
    expect(mergedSteps(rising.map(toLineStep))).toHaveLength(3);
    expect(plain(sessionLine(rising, HE))).toBe(said);
    expect(plain(foldedLine(rising, HE))).toBe(said);
    expect(plain(readHeadline(rising, HE))).toBe(said);
  });
});

describe('an open step ends at the lap button', () => {
  it('an open recovery in a repeat', () => {
    const s = step({ repeatCount: 6, repeatSteps: [step({ durationValue: 1000 }), step({ type: 'recovery', durationType: 'open' })] });
    expect(line(toLineStep(s))).toBe('6 × (1 ק״מ + התאוששות עד לחיצה על הקפה)');
  });
  it('an open run alone', () => {
    const s = step({ type: 'active', durationType: 'open' });
    expect(line(toLineStep(s))).toBe('ריצה עד לחיצה על הקפה');
    expect(stepLength(s, HE)).toBe('עד לחיצה על הקפה');
    expect(rowLength(s, HE)).toBe('ריצה עד לחיצה על הקפה');
  });
  it('a lap button is open too, and a missing number is not', () => {
    const lap = step({ type: 'recovery', durationType: 'lap_button' as never });
    expect(line(toLineStep(lap))).toBe('התאוששות עד לחיצה על הקפה');
    const missing = step({ type: 'rest' });
    expect(line(toLineStep(missing))).toBe('מנוחה');
    expect(stepLength(missing, HE)).toBe('חסרה כמות');
    expect(rowLength(missing, HE)).toBe('מנוחה');
    expect(stepLength(step({ type: 'active', durationType: 'open' }), wordsOf(en as unknown as typeof he))).toBe('Until you press lap');
  });
  it('with a word of the coach; and a note that is the whole step', () => {
    expect(line(toLineStep(step({ type: 'recovery', durationType: 'open', notes: 'הליכה' })))).toBe('התאוששות עד לחיצה על הקפה הליכה');
    expect(line(toLineStep(step({ type: 'active', durationType: 'open', notes: '70-80 דק׳ קל' })))).toBe('70-80 דק׳ קל');
  });
});

describe('the rules', () => {
  it('a set inside a set', () => {
    const s = step({ repeatCount: 3, repeatSteps: [step({ repeatCount: 2, repeatSteps: [step({ durationValue: 2000 })] }), time(180, { type: 'rest' })] });
    expect(line(toLineStep(s))).toBe('3 × (2 × 2 ק״מ + מנוחה 3 דק׳)');
  });
  it('only the same steps are one repeat', () => {
    const same = step({ durationValue: 1000, ...at(260) });
    expect(plain(foldedLine([same, same, same], HE))).toBe('3 × 1 ק״מ');
    expect(mergedSteps([fartlek, fartlek].map(toLineStep)).map((s) => line(s))).toEqual(['20 × (45 שנ׳ + התאוששות 2 דק׳)']);
    expect(mergedSteps([fartlek, { ...fartlek, notes: 'x' }].map(toLineStep))).toHaveLength(2);
    const pair = [time(60), time(30, { type: 'rest' })];
    expect(mergedSteps([...pair, ...pair, ...pair].map(toLineStep)).map((s) => line(s))).toEqual(['3 × (1 דק׳ + מנוחה 30 שנ׳)']);
  });
  it('the units are four', () => {
    expect([400, 1000, 1500, 1550, 21_097.5].map((v) => metresText(v, HE))).toEqual(['400 מ׳', '1 ק״מ', '1.5 ק״מ', '1550 מ׳', '21.1 ק״מ']);
    expect([45, 60, 90].map((v) => timeText(v, HE))).toEqual(['45 שנ׳', '1 דק׳', '1:30 דק׳']);
    expect(plain(timeText(45, HE, 90))).toBe('45 שנ׳ – 1:30 דק׳');
    expect(plain(timeText(90, HE, 150))).toBe('1:30-2:30 דק׳');
  });
  it('the number after the count is apart, so a right-to-left line does not turn the two', () => {
    expect(workoutLine({ times: 6, inner: [{ metres: 800 }] }, HE)).toBe('6 × \u2066800\u2069 מ׳');
    expect(line({ times: 6, inner: [{ kind: 'warmup', metres: 800 }] })).toBe('6 × (חימום 800 מ׳)');
  });
  it('the packs\' paces, and a pace that is only in the note', () => {
    expect(line(toLineStep(step({ durationValue: 400, ...at(210), group2Pace: { min: 220, max: 220 }, group3Pace: { min: 230, max: 235 } })), true))
      .toBe('400 מ׳ 3:30 (3:40) ((3:50-3:55)) לק״מ');
    expect(line(toLineStep(step({ durationValue: 1000, notes: '4:20' })), true)).toBe('1 ק״מ 4:20 לק״מ');
  });
  it('a clock in a note is a pace from 2:30 up; faster, it is the time of the rep', () => {
    const said = (notes: string, o: Partial<WorkoutStep> = {}) => line(toLineStep(step({ durationValue: 400, notes, ...o })), true);
    expect(said('1:20')).toBe('400 מ׳ 1:20');
    expect(said('2:29')).toBe('400 מ׳ 2:29');
    expect(said('2:30')).toBe('400 מ׳ 2:30 לק״מ');
    expect(said('1:20-1:25')).toBe('400 מ׳ 1:20-1:25');
    expect(said('3:50-4:00')).toBe('400 מ׳ 3:50-4:00 לק״מ');
    expect(said('1:20', at(200))).toBe('400 מ׳ 1:20 3:20 לק״מ');
  });
  it('the folded line keeps a run with no length: until the lap button, or in the coach\'s words', () => {
    const open = step({ type: 'active', durationType: 'open' });
    const words = step({ type: 'active', durationType: 'open', notes: '70-80 דק׳ קל' });
    const lapRest = step({ type: 'recovery', durationType: 'open' });
    expect(plain(foldedLine([open, thousands], HE))).toBe('ריצה עד לחיצה על הקפה · 6 × 1 ק״מ');
    expect(plain(foldedLine([words, thousands], HE))).toBe('70-80 דק׳ קל · 6 × 1 ק״מ');
    expect(plain(foldedLine([lapRest, thousands], HE))).toBe('6 × 1 ק״מ');
  });
  it('English', () => {
    const words = wordsOf(en as unknown as typeof he);
    expect(plain(sessionLine([warm, thousands, step({ type: 'active', durationType: 'open' })], words)))
      .toBe('Warmup 2 km · 6 × (1 km 4:20/km + Rest 1:30 min) · Run until you press lap');
  });
});

describe('the title of the day sheet, and the small line under a headline', () => {
  const paced = '1 ק״מ 4:20 לק״מ · 1 ק״מ 4:10 לק״מ · 1 ק״מ 4:00 לק״מ';
  const labels = { ...HE, warmup: 'חימום', cooldown: 'שחרור' };
  it('the title says each pace, and a saved name that is the headline is not said again', () => {
    expect(plain(readTitle(rising, '3 × 1 ק״מ', [], HE))).toBe(paced);
    expect(plain(readTitle(rising, 'יום שישי - מדיו', [], HE))).toBe(`${paced} · מדיו`);
    const times = [step({ repeatCount: 6, repeatSteps: [time(90)] })];
    expect(readTitle(times, '6 × 1:30', [], HE)).toBe('6 × 1:30 דק׳');
    expect(readTitle([], 'מדיו', [], HE)).toBe('מדיו');
  });
  it('the small line too; the same sets stay one', () => {
    const long = step({ type: 'active', durationValue: 15000, ...at(300) });
    expect(plain(readFrame([warm, long, ...rising], labels, HE))).toBe(`${paced} · חימום 2 ק״מ`);
    expect(plain(readFrame([warm, long, rising[0], rising[0], rising[0]], labels, HE))).toBe('3 × 1 ק״מ · חימום 2 ק״מ');
  });
});

describe('what is saved and sent keeps its words', () => {
  it('the title and the push line', () => {
    expect(workoutTitle(rising)).toBe('3 × 1 ק״מ');
    expect(workoutTitle([step({ repeatCount: 6, repeatSteps: [time(90)] })])).toBe('6 × 1:30');
    expect(workoutSummary([warm, thousands])).toBe('2 ק״מ + 6 × 1 ק״מ');
  });
});

describe('the week card\'s "3 ×"', () => {
  it('one row only when the row says all that differs', () => {
    expect(laddersToRead(rising)).toHaveLength(1); // its row prints every pace
    expect(laddersToRead([rising[0], rising[0], rising[0]])).toHaveLength(1);
    const bare = step({ durationValue: 1000 });
    expect(laddersToRead([rising[0], bare, bare])).toHaveLength(3);
    const hr = [70, 75, 80].map((p) => step({ durationValue: 1000, targetType: 'heart_rate', targetHrMinPct: p, targetHrMaxPct: p + 5 }));
    expect(laddersToRead(hr)).toHaveLength(3);
  });
});
