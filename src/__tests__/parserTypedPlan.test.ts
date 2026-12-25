import { beforeEach, describe, expect, it, vi } from 'vitest';
import lines from './fixtures/quick-text-lines.json';

// The model is never called: a text the reader is not sure of only has to get there.
const asked = vi.fn();
vi.mock('@anthropic-ai/sdk', () => ({ default: class { messages = { create: asked, stream: asked }; } }));
const { parseWorkoutPlan } = await import('@/lib/ai/parser');
const { parseClubText } = await import('@/lib/day-session/workout');
const { annotatePlan } = await import('@/lib/plan-builder/provenance');
const { absoluteToLibrary } = await import('@/lib/academy/book-steps');
const { fromLibrarySteps } = await import('@/lib/academy/library-draft');

beforeEach(() => { asked.mockReset(); asked.mockImplementation(() => { throw new Error('model'); }); });
const paste = async (text: string) => (await parseWorkoutPlan({ text })).workouts;
const flat = (steps: Awaited<ReturnType<typeof paste>>[number]['steps']): unknown[] => steps.flatMap((s) => [
  [s.type, s.repeatCount ?? 1, s.durationType, s.durationValue ?? null, s.targetPaceMinPerKm ?? null, s.targetPaceMaxPerKm ?? null, s.group2Pace ?? null, s.group3Pace ?? null, s.targetZone ?? null],
  ...flat(s.repeatSteps ?? []),
]);

describe('a typed plan (הדבקת טקסט)', () => {
  it("Ofer's sentence", async () => {
    const [w, ...more] = await paste('40 דקות ריצה קלה קצב 5:00');
    const pace = { min: 300, max: 300 };
    expect(more).toEqual([]);
    expect(w).toMatchObject({ name: 'ריצה קלה', steps: [{ type: 'active', durationType: 'time', durationValue: 2400, targetType: 'pace', targetPaceMinPerKm: 300, targetPaceMaxPerKm: 300, group2Pace: pace, group3Pace: pace }] });
    expect(asked).not.toHaveBeenCalled();
  });

  // The shared table: the paste, the day session and the app read a sentence the same way.
  it.each(lines.filter((l) => !l.ask && l.lang === 'he').map((l) => l.line))('the same steps as the sentence itself: %s', async (line) => {
    const [w] = await paste(`יום שלישי: ${line}`);
    expect(w.dayOfWeek).toBe(2);
    expect(flat(w.steps)).toEqual(flat(parseClubText(line).steps));
  });

  it('what is not understood goes to the model, never half a workout', async () => {
    for (const t of ['12 ק״מ קל, 4 ק״מ אחרונים קצב 4:30', 'מתגברת 12 ק״מ', '45 דקות קל + 6 סטריידים', '8×400 ב-1:30 מנוחה דקה', 'ראשון: 8 ק״מ קל\nשני: אופניים שעה']) {
      asked.mockClear();
      await expect(paste(t), t).rejects.toThrow();
      expect(asked, t).toHaveBeenCalled();
    }
  });

  it('nothing is added, and every pack keeps its pace', async () => {
    const [w] = await paste('יום שלישי - 5x1000 3:40 (3:50) ((4:00)) מנוחה 2 דקות');
    expect(w).toMatchObject({ dayOfWeek: 2, name: '5 × 1 ק״מ' });
    expect(w.steps).toHaveLength(1);
    expect(w.steps[0].repeatSteps).toMatchObject([{ durationValue: 1000, targetPaceMinPerKm: 220, group2Pace: { min: 230, max: 230 }, group3Pace: { min: 240, max: 240 } }, { type: 'rest', durationValue: 120 }]);
  });

  it('a week, in the ways the days are written', async () => {
    const say = (w: Awaited<ReturnType<typeof paste>>) => w.map((d) => [d.dayOfWeek, d.name, d.steps.length]);
    const want = [[0, 'ריצה קלה', 1], [2, '5 × 1 ק״מ', 3], [6, 'ריצה ארוכה', 1]];
    const set = 'חימום 2 ק״מ\n5x1000 קצב 3:50 מנוחה 2 דקות\nשחרור 2 ק״מ';
    expect(say(await paste(`יום ראשון: 8 ק״מ קל\nיום שלישי: ${set}\nיום רביעי: מנוחה\nשבת: ריצה ארוכה 22 ק״מ קצב 5:10`))).toEqual(want);
    expect(say(await paste(`תוכנית לשבוע 3\nא׳ 8 ק״מ קל\nג׳\n${set}\nשבת ריצה ארוכה 22 ק״מ קצב 5:10`))).toEqual(want);
    expect(say(await paste(`יום ראשון 27.12: 8 ק״מ קל\nיום שלישי 29.12\n${set}\nשבת 2/1 - ריצה ארוכה 22 ק״מ`))).toEqual(want);
  });

  it('200 seconds stay seconds', async () => {
    expect((await paste('5x200 שניות קצב 3:50 מנוחה 2 דקות'))[0].steps[0].repeatSteps![0]).toMatchObject({ durationType: 'time', durationValue: 200 });
  });

  // Review of PR 758: each of these went out as a guess, with no question.
  it.each(['2x(5x400) מנוחה 3 דקות', '5x1000 (3:50) ((4:00)) מנוחה 2 דקות', '5 ק"מ קל (5:30)', '6x1000 ב-3:15 (1:30)', '40-50 קל', '60x400', '12 ק״מ עם 5x1000 3:40',
    '06:00 10 ק״מ קל', '10 ק״מ מ-5:00 ל-4:30', '20 דקות טמפו מ-4:20 ל-4:00', '30 על 30 שניות'])('a guess goes to the model: %s', async (line) => {
    await expect(paste(`יום שלישי: ${line}`)).rejects.toThrow();
    expect(asked).toHaveBeenCalled();
    expect(parseClubText(line).ask).toBe(true);
  });

  it('what is certain is read, with no model', async () => {
    const one = async (t: string) => { const [w] = await paste(t); return [w.name, w.steps.length, w.steps[0].durationType, w.steps[0].durationValue]; };
    expect(await one('8,5 ק״מ קל')).toEqual(['ריצה קלה', 1, 'distance', 8500]);
    expect(await one('1 ש׳ קל')).toEqual(['ריצה קלה', 1, 'time', 3600]);
    expect(await one('10 ק״מ')).toEqual(['ריצה קלה', 1, 'distance', 10000]);
    expect(await one('45 דקות')).toEqual(['ריצה קלה', 1, 'time', 2700]);
    expect((await paste('10 ק״מ 5:00 (5:10) ((5:20))'))[0].steps[0]).toMatchObject({ targetPaceMinPerKm: 300, group2Pace: { min: 310, max: 310 }, group3Pace: { min: 320, max: 320 } });
    expect(asked).not.toHaveBeenCalled();
  });

  it('the rest between two sets is not the rest between the reps', () => {
    const bare = parseClubText('2x(5x400) מנוחה 3 דקות').steps;
    expect(bare.map((s) => [s.repeatCount ?? 1, s.repeatSteps?.length ?? 0, s.durationValue])).toEqual([[5, 1, 400], [1, 0, 180], [5, 1, 400]]);
    expect(parseClubText('2 סטים של 5x400 מנוחה 1, מנוחה 3 דקות בין הסטים')).toMatchObject({ ask: false, steps: [{ repeatCount: 5 }, { type: 'rest', durationValue: 180 }, { repeatCount: 5 }] });
    // One set, and its rest on a line of its own.
    expect(parseClubText('15 x 200, 100 מ׳ הליכה').steps).toHaveLength(1);
  });

  it('no pack is given a pace that is none', () => {
    expect(parseClubText('6x1000 ב-3:15 (1:30)')).toMatchObject({ why: { code: 'packs', text: '(1:30)' }, steps: [{ group2Pace: { min: 195, max: 195 } }] });
  });

  it('a day of rest was read: it is not missing', async () => {
    const plan = await parseWorkoutPlan({ text: 'ראשון: 8 ק״מ קל\nשני: מנוחה\nשלישי: 10 ק״מ קל' });
    expect(plan.restDays).toEqual([1]);
    expect(annotatePlan(plan).missingDays).toEqual([3, 4, 5, 6]);
  });

  it('a typed zone is kept in the book', () => {
    const { steps } = parseClubText('2 ק״מ חימום, 20 דקות סף, 5x1000 טמפו מנוחה 2 דקות');
    const book = absoluteToLibrary(steps, 240).steps;
    expect([book[1].targetZone, book[2].repeatSteps![0].targetZone]).toEqual(['threshold', 'tempo']);
    expect(book[1]).toMatchObject({ targetType: 'pace', intensity: expect.anything() });
    expect(book[2].repeatSteps![1].targetType).toBe('no_target');
    const plain = steps.map((s) => ({ ...s, ...(s.repeatSteps ? { repeatSteps: s.repeatSteps.map((r) => ({ ...r })) } : {}) }));
    expect(fromLibrarySteps(plain as never)).toMatchObject([{ kind: 'easy' }, { kind: 'continuous', zone: 'threshold' }, { kind: 'reps', zone: 'tempo' }]);
  });
});
