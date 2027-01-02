import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedWeeklyPlan } from '@/lib/ai/types';
import { TYPED, answer, run } from './helpers/one-week-read';

/** `entry_same_result` on: a rest the coach did not write is said (lib/ai/unwritten-rests.ts), and never taken off. No model is called. */
const stream = vi.fn();
const club = vi.hoisted(() => ({ on: true }));
vi.mock('@anthropic-ai/sdk', () => ({ default: class { messages = { stream: (...a: unknown[]) => stream(...a) }; } }));
vi.mock('@/lib/auth-session', () => ({ requireSession: async () => ({ ok: true, user: { isStaff: true } }), authError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/features/club-switch', () => ({ clubSwitchOn: async (f: string) => f === 'entry_same_result' && club.on }));
import { POST } from '@/app/api/parse-workout/route';
import { asWrittenPrompt } from '@/lib/ai/as-written';
import { WORKOUT_PARSER_SYSTEM_PROMPT } from '@/lib/ai/prompt';

const PHOTO = { image: 'iVBORw0KGgoAAAANSUhEUg==', imageMediaType: 'image/png' };
const PDF = { image: 'JVBERi0xLjQK', imageMediaType: 'application/pdf' };
const read = async (body: object, forTrainee = true): Promise<ParsedWeeklyPlan> => {
  const res = await POST(new Request('http://localhost/api/parse-workout', { method: 'POST', body: JSON.stringify({ ...body, for_trainee: forTrainee }) }) as never);
  expect(res.status).toBe(200);
  return res.json();
};
const rest = (sec: number | null, more: object = {}) => ({ order: 1, type: 'rest', durationType: sec ? 'time' : 'open', ...(sec ? { durationValue: sec } : {}), targetType: 'no_target', ...more });
const set = (n: number, ...inner: object[]) => ({ order: 1, type: 'interval', durationType: 'open', targetType: 'no_target', repeatCount: n,
  repeatSteps: [{ order: 1, type: 'interval', durationType: 'time', durationValue: 45, targetType: 'no_target', notes: 'חזק' }, ...inner] });
const week = (steps: object[], more: object = {}) => ({ workouts: [{ dayOfWeek: 2, name: 'משהו', steps, ...more }] });
const restCount = (p: ParsedWeeklyPlan) => JSON.stringify(p.workouts).match(/"type":"(?:rest|recovery)"/g)?.length ?? 0;
/** [path, written] of each rest that is said. `משהו` is a word only a model reads. */
const typed = async (text: string, ...steps: object[]) => {
  stream.mockImplementation(() => answer(week(steps)));
  const plan = await read({ text: `יום שלישי: משהו ${text}` });
  expect(stream, 'read by the model').toHaveBeenCalledTimes(1);
  expect(restCount(plan), 'every rest stays').toBe((JSON.stringify(steps).match(/"type":"(?:rest|recovery)"/g) ?? []).length);
  return plan.restsNotWritten!.map((r) => [r.stepPath.join('.'), r.written]);
};

beforeEach(() => { club.on = true; stream.mockReset(); });

describe('what the model is told', () => {
  it('the club: its prompt, to the byte', () => {
    expect(createHash('sha256').update(WORKOUT_PARSER_SYSTEM_PROMPT).digest('hex')).toBe('d9d14aa7838cc9e3b54bb33208e78574b89b56ddc18574c99805487318208646');
    expect(WORKOUT_PARSER_SYSTEM_PROMPT).toContain('3x[interval 45s pace 225-235, rest]');
    expect(WORKOUT_PARSER_SYSTEM_PROMPT).not.toContain('"written"');
  });
  it('one trainee: no example with a rest that is not in its text, and each rest says if it is written', () => {
    expect(asWrittenPrompt()).not.toContain('pace 225-235, rest]');
    expect(asWrittenPrompt()).toContain('MUST carry "written"');
    expect(asWrittenPrompt()).toContain('"written": null');
  });
});

describe.each([['photo', PHOTO], ['pdf', PDF], ['photo with a text beside it', { ...PHOTO, text: 'מנוחה 2 דקות' }]])('%s: by what the model says of each rest', (_n, body) => {
  it('only a plain true is written; false is not; the others are not known', async () => {
    const words = [true, false, 'unsure', undefined, null, 'true', 1];
    stream.mockImplementation(() => answer(week([run(1, 'warmup', 2000), ...words.map((written) => rest(120, { written })), set(3, rest(60, { written: false }))])));
    const plan = await read(body);
    expect(plan.restsNotWritten).toEqual([
      { dayOfWeek: 2, partIndex: 1, stepPath: [2], written: 'no' },
      ...[3, 4, 5, 6, 7].map((i) => ({ dayOfWeek: 2, partIndex: 1, stepPath: [i], written: 'unknown' })),
      { dayOfWeek: 2, partIndex: 1, stepPath: [8, 1], written: 'no' },
    ]);
    expect(restCount(plan)).toBe(8);
    // The model's word is not part of the plan: an app sends back every field of a step.
    expect(JSON.stringify(plan.workouts)).not.toContain('"written"');
  });
});

describe('a text the model read: by the text', () => {
  it('the case it was made for: a rest inside 3x45 that nobody wrote', async () => {
    const TEXT = '3 קמ חימום 4:40, 2 דק מנוחה, 3x45שנ 3:50 (4:00) ((4:10)), 2 דק מנוחה, 4x30שנ מתגברת + 60 מנוחה, 2 קמ צינון';
    const plan = (inner: object) => [run(1, 'warmup', 3000), rest(120), set(3, inner), rest(120), set(4, rest(60)), run(6, 'cooldown', 2000)];
    expect(await typed(TEXT, ...plan(rest(null)))).toEqual([['2.1', 'no']]);
    stream.mockClear();
    expect(await typed(TEXT, ...plan(rest(90)))).toEqual([['2.1', 'no']]);
    stream.mockClear();
    // As long as the two that are written: which of the three was added is not known.
    expect(await typed(TEXT, ...plan(rest(120)))).toEqual([['1', 'unknown'], ['2.1', 'unknown'], ['3', 'unknown']]);
  });
  it.each<[string, object[]]>([
    ['6x800 מנוחה 2 דקות', [rest(120)]], ['6x800 2 דק׳ הליכה', [rest(120)]], ['6x800 עם מנוחה של דקה וחצי', [rest(90)]], ['6x800 מנוחה 1:30', [rest(90)]],
    ['6x800 מנוחה 90', [rest(90)]], ['6x800 מנוחה 2', [rest(120)]], ['6x800 90 שנ׳ עמידה', [rest(90)]], ['6x800 מנוחה 2-3 דקות', [rest(150)]], ['6x800 מנוחה דקה', [rest(60)]],
    ['6x800, 200 מ׳ ג׳וג', [{ ...rest(null), type: 'recovery', durationType: 'distance', durationValue: 200 }]],
    ['6x800, 400 מ׳ קל', [{ ...rest(null), type: 'recovery', durationType: 'distance', durationValue: 400 }]],
    ['5x45 עליה, ג׳וג בירידה', [rest(null)]], ['6x800 with 2 min rest', [rest(120)]], ['6x800 with 90s jog', [rest(90)]],
    ['45, 45, 45 מנוחה 2 דקות בין כולם', [rest(120), rest(120)]],
  ])('"%s": written', async (text, rests) => expect(await typed(text, set(6), ...rests)).toEqual([]));

  it.each<[string, object, string]>([
    ['6x800 (3:50)', rest(120), 'no'], ['6x800 (3:50)', rest(null), 'no'], ['6x800 בלי מנוחה', rest(null), 'no'], ['6x800 without rest', rest(90), 'no'],
    // The length is there and no word says that it is a rest; a rest is there and not how long; another length is there.
    ['6x800, 2 דקות', rest(120), 'unknown'], ['6x800 מנוחה מלאה', rest(180), 'unknown'], ['6x800 מנוחה 2 דקות', rest(90), 'unknown'], ['6x800 מנוחה 2 דקות', rest(null), 'unknown'],
    // 45 seconds are the length of what is run.
    ['3x45שנ מנוחה', rest(45), 'unknown'],
  ])('"%s": %o is %s', async (text, step, written) => expect(await typed(text, set(6), step)).toEqual([['1', written]]));

  it('what the model says of itself is not asked', async () => expect(await typed('6x800 (3:50)', set(6, rest(60, { written: true })))).toEqual([['0.1', 'no']]));
  it('each day by its own words', async () => {
    stream.mockImplementation(() => answer({ workouts: [{ ...week([set(6, rest(120))]).workouts[0] }, { ...week([set(6, rest(120))]).workouts[0], dayOfWeek: 4 }] }));
    const plan = await read({ text: 'יום שלישי: משהו 6x800\nיום חמישי: משהו 6x800 מנוחה 2 דקות' });
    expect(plan.restsNotWritten).toEqual([{ dayOfWeek: 2, partIndex: 1, stepPath: [0, 1], written: 'no' }]);
  });
  it('a workout on a day the text does not name: not known', async () => {
    stream.mockImplementation(() => answer(week([set(6, rest(120))], { dayOfWeek: 5 })));
    expect((await read({ text: 'יום שלישי: משהו 6x800 מנוחה 2 דקות' })).restsNotWritten).toMatchObject([{ dayOfWeek: 5, written: 'unknown' }]);
  });
  it('the path is of the steps that came back, after an added warm-up was taken off', async () => {
    stream.mockImplementation(() => answer(week([run(1, 'warmup', 2000), set(6), rest(60)])));
    const plan = await read({ text: 'יום שלישי: משהו 6x800' });
    expect(plan.workouts[0].steps.map((s) => s.type)).toEqual(['interval', 'rest']);
    expect(plan.restsNotWritten).toMatchObject([{ stepPath: [1], written: 'no' }]);
  });
});

it('a text with no model: its rests were read from it', async () => {
  const plan = await read({ text: TYPED });
  expect(stream).not.toHaveBeenCalled();
  expect(restCount(plan)).toBeGreaterThan(0);
  expect(plan.restsNotWritten).toEqual([]);
});

it.each([['off', false, true], ['the club’s plan', true, false]])('%s: not said', async (_n, on, forTrainee) => {
  club.on = on;
  stream.mockImplementation(() => answer(week([set(3, rest(60))])));
  const plan = await read(PHOTO, forTrainee);
  expect(plan).not.toHaveProperty('restsNotWritten');
  expect(stream.mock.calls[0][0].system).toBe(WORKOUT_PARSER_SYSTEM_PROMPT);
});
