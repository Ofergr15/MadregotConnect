import { describe, expect, it, vi } from 'vitest';

/** Item 156: one text for all levels, read for each apart. The AI service is a stand-in (helpers/programme-model). */
vi.mock('@anthropic-ai/sdk', async () => ({ default: (await import('./helpers/programme-model')).default }));

import type { ParsedWorkout } from '@/lib/ai/types';
import { readProgramme } from '@/lib/academy/programme/read';
import { edited, isAnswer, kmOf, withAnswers } from '@/lib/academy/programme/questions';
import { firstByOf, withFirstBy, withoutFirstBy } from '@/lib/plans/first-by';
import { levelNumbers, oneDayALine, splitLevels } from '@/lib/academy/programme/text';

/** The text of the drawing (picture 20). */
const PLAN = `בכל שלישי: חימום 2, שחרור 1.5
רמה 4
ראשון 10 קל, שלישי 8×800 ב־3:45
רביעי 8 קל, שישי ארוכה 24
רמה 5
ראשון 8 קל, שלישי 6×800 ב־4:20
רביעי 6 קל, שישי ארוכה 1?
רמות 6 ו־7
ראשון 6 קל, שלישי 5×800 ב־4:50
רביעי 5 קל, שישי ארוכה 14
רמה 8
ראשון 5 קל, שלישי 8×400 ב־5:10
רביעי 5 קל, שישי ארוכה 10
רמה 10
ראשון 4 קל`;
const LEVELS = [4, 5, 6, 7, 8, 9];
const flat = (w: ParsedWorkout) => w.steps.flatMap((s) => (s.repeatSteps ? s.repeatSteps.map((r) => ({ ...r, times: s.repeatCount })) : [s]));

describe('the levels of a text', () => {
  it.each([['6 ו־7', [6, 7]], ['6-8', [6, 7, 8]], ['4, 5 ו-9', [4, 5, 9]], ['7', [7]]])('%s', (t, n) => expect(levelNumbers(t)).toEqual(n));
  it('a heading, with or without a colon, and what is for all of them', () => {
    expect(splitLevels('כותרת\nרמה 4: ראשון 10 קל\nשני 5\nכל הרמות: שבת מתיחות\nדבוקה 5 -\nשלישי 6×800')).toEqual({
      common: ['כותרת', 'שבת מתיחות'], parts: [{ levels: [4], text: 'ראשון 10 קל\nשני 5' }, { levels: [5], text: 'שלישי 6×800' }] });
  });
  it('days on one line, and "two kilometres" is no Monday', () => {
    expect(oneDayALine('ראשון 10 קל, שלישי 8×800')).toBe('ראשון 10 קל\nשלישי 8×800');
    expect(oneDayALine('ראשון 10 קל, שני ק״מ שחרור')).toBe('ראשון 10 קל, שני ק״מ שחרור');
  });
});

describe('the plan of the drawing', () => {
  it('four workouts and the km of each level, a level that is not ours apart, and nothing invented', async () => {
    const r = await readProgramme(PLAN, LEVELS);
    expect(Object.keys(r.levels)).toEqual(['4', '5', '6', '7', '8']);
    const km = Object.fromEntries(Object.entries(r.levels).map(([n, l]) => [n, kmOf(withAnswers(l.base, l.questions, l.answers), l.questions.some((q) => q.kind === 'distance')).km]));
    expect(km).toEqual({ 4: 51.9, 5: null, 6: 32.5, 7: 32.5, 8: 26.7 });
    expect(Object.values(r.levels).map((l) => l.base.map((w) => w.dayOfWeek))).toEqual(Array(5).fill([0, 2, 3, 5]));
    expect(Object.values(r.levels).flatMap((l) => l.notRead)).toEqual([]);
    expect(r.unknown).toMatchObject([{ id: 'u1', name: '10', text: 'ראשון 4 קל', placedIn: null }]);
  });

  it('each level has its own written pace', async () => {
    const r = await readProgramme(PLAN, LEVELS);
    const pace = (n: number) => flat(r.levels[n].base[1]).find((s) => s.type === 'interval' || s.targetPaceMinPerKm)?.targetPaceMinPerKm;
    expect([4, 5, 6, 7, 8].map(pace)).toEqual([225, 260, 290, 290, 310]);
  });

  it('the rest is asked in every level, the km that are not legible in one, and none has an answer', async () => {
    const r = await readProgramme(PLAN, LEVELS);
    for (const n of [4, 6, 7, 8]) expect(r.levels[n].questions.map((q) => [q.kind, q.dayOfWeek])).toEqual([['rest', 2]]);
    expect(r.levels[5].questions.map((q) => [q.kind, q.dayOfWeek, q.said])).toEqual([['rest', 2, null], ['distance', 5, '1?']]);
    expect(Object.values(r.levels).every((l) => !Object.keys(l.answers).length)).toBe(true);
    // Not in the plan until somebody answers, and no trace of the number that stood for it.
    expect(JSON.stringify(Object.values(r.levels).map((l) => withAnswers(l.base, l.questions, {})))).not.toMatch(/"type":"(rest|recovery)"|\b47(000)?\b/);
  });

  it('the answers go in, and come out again', async () => {
    const l = (await readProgramme(PLAN, LEVELS)).levels[5];
    const [rest, far] = l.questions;
    const done = withAnswers(l.base, l.questions, { [rest.id]: { seconds: 90 }, [far.id]: { metres: 16000 } });
    expect(kmOf(done, false)).toEqual({ km: 38.3 });
    expect(flat(done[1]).filter((s) => s.type === 'rest')).toMatchObject([{ durationType: 'time', durationValue: 90, times: 6 }]);
    expect(withAnswers(l.base, l.questions, { [rest.id]: { none: true } }).flatMap(flat).some((s) => s.type === 'rest')).toBe(false);
  });
});

it('a rest that is written is not asked, "no rest" neither', async () => {
  const r = await readProgramme('רמה 4\nשלישי 6×800 ב־4:20 מנוחה 90 שנ׳\nרמה 5\nשלישי 10 קל', LEVELS);
  expect(r.levels[4].questions).toEqual([]);
  expect(flat(r.levels[4].base[0]).some((s) => s.type === 'rest' && s.durationValue === 90)).toBe(true);
});

it('no pace of a club pack stays beside the pace of the level', async () => {
  const r = await readProgramme('רמה 4\nשלישי 6×800 ב־4:20 (4:35) [4:50] מנוחה 90 שנ׳', LEVELS);
  expect(r.levels[4].base).toHaveLength(1);
  expect(JSON.stringify(r)).not.toMatch(/group[23](Pace|HeartRate)/);
});

it('two workouts of one day stay two, each with its own question', async () => {
  const r = await readProgramme('רמה 4\nשלישי 6×800 ב־4:20\nשלישי 4×400 ב־4:00', LEVELS);
  expect(r.levels[4].base.map((w) => w.partIndex)).toEqual([1, 2]);
  const ids = r.levels[4].questions.map((q) => q.id);
  expect(new Set(ids).size).toBe(2);
  const one = withAnswers(r.levels[4].base, r.levels[4].questions, { [ids[1]]: { seconds: 60 } });
  expect(one.map((w) => flat(w).some((s) => s.type === 'rest'))).toEqual([false, true]);
});

it('a number that is half legible in a set is said, and not guessed', async () => {
  const r = await readProgramme('רמה 4\nראשון 10 קל\nשלישי 6×8?0 ב־4:20', LEVELS);
  expect(r.levels[4].base).toHaveLength(1);
  expect(r.levels[4].notRead).toEqual(['שלישי 6×8?0 ב־4:20']);
});

it('no level in it, and nothing to run in it', async () => {
  await expect(readProgramme('ראשון 10 קל', LEVELS)).rejects.toMatchObject({ name: 'NoLevelsError' });
  await expect(readProgramme('רמה 4\nשבת מנוחה', LEVELS)).rejects.toMatchObject({ code: 'empty_parse' });
});

it('only the answers a question takes', () => {
  const rest = { kind: 'rest' as const }, far = { kind: 'distance' as const };
  expect([isAnswer(rest, { seconds: 90 }), isAnswer(rest, { metres: 200 }), isAnswer(rest, { none: true }), isAnswer(far, { metres: 16000 }), isAnswer(far, { open: true })]).toEqual([true, true, true, true, true]);
  expect([isAnswer(rest, { seconds: 0 }), isAnswer(rest, { open: true }), isAnswer(rest, { seconds: 90, none: true }), isAnswer(far, { none: true }), isAnswer(far, { metres: '16' }), isAnswer(far, null)]).toEqual(Array(6).fill(false));
});

it('the editor: a day that did not change keeps its question, a changed set with no rest is asked again', async () => {
  const l = (await readProgramme(PLAN, LEVELS)).levels[4];
  const shown = withAnswers(l.base, l.questions, {});
  const easy = edited(l, shown.map((w) => (w.dayOfWeek === 0 ? { ...w, steps: [{ ...w.steps[0], durationValue: 12000 }] } : w)));
  expect(easy.questions.map((q) => q.id)).toEqual(l.questions.map((q) => q.id));
  expect(easy.kept).toEqual([2, 3, 5]);
  const set = edited({ ...l, answers: { [l.questions[0].id]: { seconds: 90 } } }, shown);
  expect([set.questions.length, set.answers]).toEqual([1, {}]);
});

it('which draft wrote a week: beside the text of the row, one at a time, and never in what is shown', () => {
  const once = withFirstBy('[built in-app]', 'd1'), twice = withFirstBy(once, 'd2');
  expect([firstByOf(once), firstByOf(twice), withoutFirstBy(twice), withoutFirstBy(withFirstBy(null, 'd1'))]).toEqual(['d1', 'd2', '[built in-app]', null]);
  for (const text of ['[built in-app]', 'א׳ קלה 10\nג׳ 6×800', '', null]) expect([withoutFirstBy(text), firstByOf(text)]).toEqual([text, null]);
});
