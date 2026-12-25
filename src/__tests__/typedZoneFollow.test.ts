// After PR 758: a guessed effort in the book stays without a pace, half marathon in more spellings is not marathon pace, and
// the step's word is hidden only by a real pace. What was sent in the words of before is not a change.
import { describe, expect, it } from 'vitest';
import { fromLibrarySteps, toLibrarySteps, type DraftStep } from '@/lib/academy/library-draft';
import { parseQuickText } from '@/lib/academy/quick-text';
import { parseWorkout } from '@/lib/day-session/model';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { isWhatWasSent, withTextMark } from '@/lib/garmin/watch-text';
import { sameOnWatch } from '@/lib/watch/changes';
import { serializeWatchWorkout } from '@/lib/watch/serialize';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';

describe('a guessed effort in the academy editor', () => {
  const stored = (line: string) => JSON.parse(JSON.stringify(parseWorkout(line).steps)) as never[];
  const paced = (steps: ReturnType<typeof toLibrarySteps>): number => steps.reduce((n, s) => n + (s.targetType === 'pace' || s.intensity ? 1 : 0) + paced(s.repeatSteps ?? []), 0);

  it.each(['10x400 מנוחה דקה', '8 האצות של 100 מטר', '10 ק״מ', '2 ק״מ חימום, 6x1000 מנוחה 2 דקות, 2 ק״מ שחרור'])('opened and saved as it is, no pace: %s', (line) => {
    const draft = fromLibrarySteps(stored(line));
    expect(draft).not.toBeNull();
    expect(draft!.every((d) => !('zone' in d) || d.zone === null)).toBe(true);
    const saved = toLibrarySteps(draft!);
    expect(paced(saved)).toBe(0);
    // Nothing is lost either: opening it again gives the same.
    expect(fromLibrarySteps(saved)).toEqual(draft);
    expect(saved.map((s) => s.targetZone ?? s.repeatSteps?.[0].targetZone)).toEqual(stored(line).map((s: WorkoutStep) => s.repeatSteps?.[0].targetZone ?? s.targetZone));
  });
  it.each(['20 דקות סף', '5x1000 טמפו מנוחה 2 דקות', '8 ק״מ קצב מרתון'])('an effort that was typed keeps its zone and pace: %s', (line) => {
    const draft = fromLibrarySteps(stored(line))!;
    expect((draft[0] as { zone: string }).zone).toBeTruthy();
    expect(paced(toLibrarySteps(draft))).toBe(1);
  });
  it.each(['10x400 מנוחה דקה', '10 ק״מ'])('a zone the coach picks in the form is kept: %s', (line) => {
    const [first] = fromLibrarySteps(stored(line))!;
    const saved = toLibrarySteps([{ ...first, zone: 'sprint' } as DraftStep]);
    expect(paced(saved)).toBe(1);
    expect(fromLibrarySteps(saved)).toMatchObject([{ zone: 'sprint' }]);
  });
  it('easy, fast and sprint that a coach chose before stay chosen', () => {
    const chosen: DraftStep[] = [{ kind: 'easy', role: 'warmup', metres: 2000 }, { kind: 'continuous', measure: 'time', value: 1200, zone: 'easy' }, { kind: 'reps', count: 6, measure: 'distance', value: 400, zone: 'interval', restSec: 60 }];
    expect(fromLibrarySteps(toLibrarySteps(chosen))).toEqual(chosen);
  });
});

it.each(['5 ק״מ ½ מרתון', '5 ק״מ 0.5 מרתון', '5 ק״מ קצב מחצית מרתון', '5 ק״מ במחצית המרתון', '5 ק״מ חצי - מרתון', '5km half - marathon pace', '5km ½ marathon pace', '5km 0.5 marathon pace', '5km semi marathon', '5km semi-marathon pace', '5km semi mp'])('half marathon, not marathon pace: %s', (line) => {
  const read = parseQuickText(line);
  expect(JSON.stringify(read.steps)).not.toContain('marathon_pace');
  expect(read).toMatchObject({ ask: true, steps: [{ length: { measure: 'distance', value: 5000 } }] });
  expect(read.unknown.join(' ')).toMatch(/מרתון|marathon|mp/);
});
it.each(['5km marathon pace', '5km mp', '5 ק״מ קצב מרתון', '10.5 ק״מ מרתון'])('marathon pace as before: %s', (line) => {
  expect(parseQuickText(line).steps[0]).toMatchObject({ effort: { zone: 'marathon_pace' } });
});

const PACES = { threshold: { min: 230, max: 235 }, marathon_pace: { min: 255, max: 260 } };
const step = (targetZone: string, notes?: string): WorkoutStep => ({ order: 1, type: 'active', durationType: 'time', durationValue: 1200, targetType: 'no_target', targetZone, notes });
const wk = (s: WorkoutStep): ParsedWorkout => ({ dayOfWeek: 4, name: 'x', steps: [s] });
const text = (s: WorkoutStep, profile: object = {}) => {
  const said = convertToGarminWorkout(wk(s), profile as never).workoutSegments[0].workoutSteps[0].description;
  expect(serializeWatchWorkout(wk(s), { paceProfile: profile as never }).blocks[0].steps[0].displayName).toBe(said);
  return said;
};

describe("the step's word beside a note with a time", () => {
  it.each([
    'ג׳ל אחרי 10:00', 'ג׳ל אחרי 5:00', 'ג׳ל ב-5:00', 'מנוחה 3:00 בסוף', '2:00 ג׳וג בסוף', 'עד 1:40:00', 'יוצאים ב-6:30', 'שתייה כל 5:00', '3:52 ג׳ל', 'ג׳ל נוסף 5:00',
  ])('is there: %s', (notes) => {
    expect(text(step('threshold', notes))).toBe(`סף ${notes}`);
    expect(text(step('threshold', notes), PACES)).toBe(`סף 3:50-3:55 ${notes}`);
  });
  it.each(['סף 3:52', '3:52', '3:50-3:55 ג׳ל', '3:50 (4:00) ((4:10))', 'בקצב 3:52, ג׳ל', '3:52 לק״מ', 'ב-3:52', '3:52/km'])('a real pace stands alone: %s', (notes) => {
    expect(text(step('threshold', notes))).toBe(notes);
    expect(text(step('threshold', notes), PACES)).toBe(notes);
  });
  it.each([['marathon_pace', 'קצב מרתוני'], ['marathon_pace', 'בקצב המרתון'], ['threshold', 'קצב ספי'], ['threshold', 'מהסף']])('is said once: %s, %s', (zone, notes) => {
    expect(text(step(zone, notes))).toBe(notes);
  });
  it('a longer word is not it', () => expect(text(step('threshold', 'ספירת צעדים'))).toBe('סף ספירת צעדים'));
});

describe('what was sent in earlier words is no change', () => {
  const build = (w: ParsedWorkout) => (words?: never) => convertToGarminWorkout(w, {}, { text: words });
  const same = (w: ParsedWorkout, sent: unknown) => isWhatWasSent(build(w) as never, sent, sameOnWatch);
  /** As the two earlier versions sent it. */
  const row = (w: ParsedWorkout, description: string | undefined, mark?: number) => {
    const g = JSON.parse(JSON.stringify(convertToGarminWorkout(w, {})));
    if (description) g.workoutSegments[0].workoutSteps[0].description = description; else delete g.workoutSegments[0].workoutSteps[0].description;
    return mark ? { ...g, watchText: mark } : g;
  };
  const gel = wk(step('threshold', 'ג׳ל אחרי 10:00')), marathon = wk(step('marathon_pace', 'קצב מרתוני')), bare = wk(step('threshold'));
  it('sent with mark 2, in the words of then', () => {
    expect(same(gel, row(gel, 'ג׳ל אחרי 10:00', 2))).toBe(true);
    expect(same(marathon, row(marathon, 'קצב מרתון קצב מרתוני', 2))).toBe(true);
    expect(same(bare, row(bare, 'סף', 2))).toBe(true);
  });
  it('sent with no mark, before any word was printed', () => {
    expect(same(bare, row(bare, undefined))).toBe(true);
    expect(same(marathon, row(marathon, 'קצב מרתוני'))).toBe(true);
  });
  it('sent now, it carries a new mark and only the new words count', () => {
    const now = withTextMark(convertToGarminWorkout(gel, {})) as unknown as { watchText: number };
    expect(now.watchText).toBe(3);
    expect(same(gel, now)).toBe(true);
    expect(same(gel, row(gel, 'ג׳ל אחרי 10:00', 3))).toBe(false);
  });
  it('a real edit is still seen, whichever words it was sent in', () => {
    const edited = wk({ ...gel.steps[0], durationValue: 1500 });
    for (const mark of [undefined, 2, 3]) expect(same(edited, row(gel, 'ג׳ל אחרי 10:00', mark))).toBe(false);
  });
});

describe('"ו-" starts the next part when both have a length and a word of their own', () => {
  const said = (line: string) => { const { steps, ask } = parseQuickText(line); return [ask, ...steps.map((s) => (s.kind === 'reps' ? `${s.count}x${s.work.value}` : s.length?.value))]; };
  it.each([
    ['3 ק״מ חימום ו-2 ק״מ שחרור', false, 3000, 2000], ['20 דקות סף ו-2 ק״מ שחרור', false, 1200, 2000], ['10 דקות חימום ו-8x400 מנוחה 1', false, 600, '8x400'],
    ['2 ק״מ חימום ו-20 דקות טמפו ו-2 ק״מ שחרור', false, 2000, 1200, 2000], ['שעה ו-10', false, 4200], ['שעה ו-15 דקות סף', false, 4500],
    // After the long run, or 5 of the 18?
    ['18 ק״מ ארוכה ו-5 ק״מ קצב מרתון', true, 18000, 5000], ['ריצה ארוכה 18 ק״מ, ו-5 ק״מ קצב 4:10', true, 18000, 5000], ['18 ק״מ ארוכה ו-2 ק״מ שחרור', false, 18000, 2000],
    ['שעה ו-10 ק״מ', true, 3600], ['שעה ו-10 ק״מ קל', true, 3600], ['10 ק״מ ו-2 ק״מ שחרור', true, 10000],
  ])('%s', (line, ...want) => expect(said(line)).toEqual(want));
});
