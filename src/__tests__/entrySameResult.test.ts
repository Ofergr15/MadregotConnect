import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedWeeklyPlan, ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { LOOSE, NEW_STYLE, OLD_STYLE, TYPED, answer, open, reps, run } from './helpers/one-week-read';

/** `entry_same_result` on: one trainee's week, by photo, PDF or text. Off: entrySameResultOff.test.ts. */
const stream = vi.fn();
const club = vi.hoisted(() => ({ on: true }));
vi.mock('@anthropic-ai/sdk', () => ({ default: class { messages = { stream: (...a: unknown[]) => stream(...a) }; } }));
vi.mock('@/lib/auth-session', () => ({ requireSession: async () => ({ ok: true, user: { isStaff: true } }), authError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/features/club-switch', () => ({ clubSwitchOn: async (f: string) => f === 'entry_same_result' && club.on }));
import { POST } from '@/app/api/parse-workout/route';
import { AS_WRITTEN_RULES, asWrittenPrompt } from '@/lib/ai/as-written';
import { WORKOUT_PARSER_SYSTEM_PROMPT } from '@/lib/ai/prompt';
import { buildPlannedWorkout } from '@/lib/academy/adherence';
import { FEATURES } from '@/lib/features/flags';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { matchActivityParts } from '@/lib/plans/activity-matcher';

const PHOTO = { image: 'iVBORw0KGgoAAAANSUhEUg==', imageMediaType: 'image/png' };
const PDF = { image: 'JVBERi0xLjQK', imageMediaType: 'application/pdf' };
const read = async (body: object, forTrainee: unknown = true): Promise<ParsedWeeklyPlan> => {
  const res = await POST(new Request('http://localhost/api/parse-workout', { method: 'POST', body: JSON.stringify({ ...body, for_trainee: forTrainee }) }) as never);
  expect(res.status).toBe(200);
  return res.json();
};
const says = (plan: unknown) => stream.mockImplementation(() => answer(plan));
const day = (steps: unknown[], more: object = {}) => ({ workouts: [{ dayOfWeek: 2, name: 'יום שלישי', steps, ...more }] });
const one = async (steps: unknown[], more: object = {}, body: object = PHOTO) => { says(day(steps, more)); return (await read(body)).workouts[0]; };
/** What a runner is given: the name, and each step's kind, length and rounds. */
const shown = (w: ParsedWorkout) => [w.dayOfWeek, w.name, ...w.steps.map((s: WorkoutStep) => [s.type, s.repeatCount ?? 1, s.durationType, s.durationValue,
  ...(s.repeatSteps ?? []).map((r) => [r.type, r.durationType, r.durationValue])])];

beforeEach(() => { club.on = true; stream.mockReset(); says(OLD_STYLE); });

describe('the same week from every way in', () => {
  const WEEK = [
    [0, 'ריצה קלה', ['active', 1, 'distance', 8000]],
    [2, '6 × 800 מ׳', ['interval', 6, 'distance', 800, ['interval', 'distance', 800], ['rest', 'time', 120]]],
    [4, 'ריצה קלה', ['active', 1, 'time', 3600]],
    [5, '5 × 1 ק״מ', ['warmup', 1, 'distance', 2000], ['interval', 5, 'distance', 1000, ['interval', 'distance', 1000], ['rest', 'time', 120]], ['cooldown', 1, 'distance', 2000]],
  ];
  const MISSING = [{ dayOfWeek: 2, partIndex: 1, parts: ['warmup', 'cooldown'] }];
  const lengths = (p: ParsedWeeklyPlan) => p.workouts.map((w) => [...shown(w).slice(0, 2), ...w.steps.map((s) => (s.repeatSteps ? shown(w)[2 + w.steps.indexOf(s)] : [s.type, 1, s.durationType, s.durationValue]))]);

  it('typed: with no model', async () => {
    const plan = await read({ text: TYPED });
    expect(stream).not.toHaveBeenCalled();
    expect(plan.workouts.map((w) => [w.name, w.steps.map((s) => s.type)])).toEqual(WEEK.map(([, name, ...steps]) => [name, steps.map((s) => (s as string[])[0])]));
    expect(lengths(plan).filter((w) => w[0] !== 2 && w[0] !== 5)).toEqual([WEEK[0], WEEK[2]]);
    expect(plan.notWritten).toEqual(MISSING);
  });
  it.each([['photo', PHOTO, NEW_STYLE], ['pdf', PDF, NEW_STYLE]])('%s, a model that keeps the rules', async (_way, body, plan) => {
    says(plan);
    const got = await read(body);
    expect(got.workouts.map(shown)).toEqual(WEEK);
    expect(got.notWritten).toEqual(MISSING);
  });
  it('an answer in the old style: names, lengths and the end are put right; from a photo an added warm-up cannot be told from a written one', async () => {
    const got = await read(PHOTO);
    expect(got.workouts.filter((w) => w.dayOfWeek !== 2).map(shown)).toEqual(WEEK.filter((w) => w[0] !== 2));
    expect(got.workouts[1].name).toBe('6 × 800 מ׳');
  });
  it('a text that went to the model, in the old style: what the text does not have is taken off', async () => {
    const got = await read({ text: LOOSE });
    expect(stream).toHaveBeenCalledTimes(1);
    expect(shown(got.workouts[1])).toEqual(WEEK[1]);
    expect(got.workouts[3].steps[0]).toMatchObject({ type: 'warmup', durationValue: 2000 });
    expect(got.notWritten).toEqual(MISSING);
  });
});

describe('who asks', () => {
  it.each([['the switch is off', false, true], ['nobody said it is for a trainee', true, null], ['not a yes', true, 'yes']])('%s: the club reading', async (_n, on, forTrainee) => {
    club.on = on;
    const plan = await read(PHOTO, forTrainee);
    expect(stream.mock.calls[0][0].system).toBe(WORKOUT_PARSER_SYSTEM_PROMPT);
    expect(plan.workouts.map((w) => w.name)).toEqual(['יום ראשון', 'שלישי', 'חמישי', 'שישי']);
    expect(plan).not.toHaveProperty('notWritten');
  });
  it('asked: the prompt with other rules, each of them replaced once and nothing else', async () => {
    await read(PHOTO);
    expect(stream.mock.calls[0][0].system).toBe(asWrittenPrompt());
    for (const [was, now] of AS_WRITTEN_RULES) {
      expect(WORKOUT_PARSER_SYSTEM_PROMPT.split(was), was).toHaveLength(2);
      expect(asWrittenPrompt()).toContain(now);
      expect(asWrittenPrompt()).not.toContain(was);
    }
    expect(asWrittenPrompt()).not.toMatch(/add a 2km warmup|Simple Hebrew day names/);
  });
  it('off by default', () => expect(FEATURES.entry_same_result.defaultEnabled).toBe(false));
});

describe('1. nothing nobody wrote', () => {
  const set = reps(6, 800, '3:40', 120, 2);
  it('written in words or as a length: it stays', async () => {
    for (const text of ['יום שלישי: חימום ואז משהו 6x800 (3:50)', 'יום שלישי: 2 ק״מ ואז משהו 6x800 (3:50) ועוד 1.5']) {
      says(day([run(1, 'warmup', 2000), set, run(3, 'cooldown', 1500)]));
      const [w] = (await read({ text })).workouts;
      expect(w.steps[0], text).toMatchObject({ type: 'warmup', durationValue: 2000 });
    }
  });
  it('only the lengths the old rule named are taken off', async () => {
    says(day([run(1, 'warmup', 3000), set, run(3, 'cooldown', 1500)]));
    const plan = await read({ text: 'יום שלישי: משהו 6x800 (3:50)' });
    expect(plan.workouts[0].steps.map((s) => s.type)).toEqual(['warmup', 'interval']);
    expect(plan.notWritten).toEqual([{ dayOfWeek: 2, partIndex: 1, parts: ['cooldown'] }]);
  });
  it('an easy day and a long run miss nothing; a practice that came in parts is one, and misses what is not in it', async () => {
    says({ workouts: [
      { dayOfWeek: 0, name: 'x', steps: [open('8 ק״מ קל')] }, { dayOfWeek: 6, name: 'ריצה ארוכה', steps: [run(1, 'active', 24000)] },
      { dayOfWeek: 2, name: 'חימום', partKind: 'warmup', partIndex: 1, steps: [run(1, 'warmup', 3000)] },
      { dayOfWeek: 2, name: 'מרכזי', partKind: 'main', partIndex: 2, steps: [reps(6, 800, '3:40', 120, 1)] },
    ] });
    expect((await read(PHOTO)).notWritten).toEqual([{ dayOfWeek: 2, partIndex: 1, parts: ['cooldown'] }]);
  });
});

describe('2. the name', () => {
  it.each([
    ['יום שלישי', '6 × 800 מ׳'], ['ג׳', '6 × 800 מ׳'], ['שלישי 5.1', '6 × 800 מ׳'], ['אימון יום שלישי', '6 × 800 מ׳'], ['', '6 × 800 מ׳'], ['אימון אינטרוולים', '6 × 800 מ׳'],
    ['יום שלישי - פירמידה', 'פירמידה'], ['פירמידה (שלישי)', 'פירמידה'], ['ערב השדים', 'ערב השדים'], ['שני סטים של 800', 'שני סטים של 800'],
    ['שלישי - ערב', '6 × 800 מ׳ - ערב'], ['שלישי בוקר', '6 × 800 מ׳ - בוקר'], ['שלישי (אופציה)', '6 × 800 מ׳ - אופציה'],
  ])('"%s" is "%s"', async (name, want) => expect((await one([reps(6, 800, '3:40', 120, 1)], { name })).name).toBe(want));

  it.each<[string, unknown[], string]>([
    ['easy', [open('8 ק״מ קל')], 'ריצה קלה'], ['long', [run(1, 'active', 24000)], 'ריצה ארוכה'],
    ['tempo', [run(1, 'warmup', 2000), { ...run(2, 'active', 8000, 'טמפו 4:00'), targetZone: 'tempo' }], 'טמפו'],
  ])('%s, called by its day', async (_n, steps, want) => expect((await one(steps)).name).toBe(want));

  it('a day nobody could read is still asked about', async () => {
    says({ workouts: [{ dayOfWeek: 9, name: 'יום שלישי', steps: [reps(6, 800, '3:40', 120, 1)] }] });
    expect((await read(PHOTO)).workouts[0].name).toBe('6 × 800 מ׳ · לבדוק באיזה יום');
  });
});

describe('3. the length of an easy run', () => {
  it.each<[string, object]>([
    ['8 ק״מ קל', { durationType: 'distance', durationValue: 8000, notes: 'קל' }],
    ['ריצה קלה 8.5 ק"מ, ג׳ל בסוף', { durationType: 'distance', durationValue: 8500, notes: 'ריצה קלה ג׳ל בסוף' }],
    ['12-14 ק״מ קל', { durationType: 'distance', durationValue: 13000, notes: '12-14 ק״מ קל' }],
    ['60-80 דקות קל', { durationType: 'time', durationValue: 3600, durationMaxValue: 4800 }],
    ['45 דקות', { durationType: 'time', durationValue: 2700 }],
  ])('%s', async (notes, want) => expect((await one([open(notes)])).steps[0]).toMatchObject(want));
  it.each(['קל', 'קל, אחרי 2 ק״מ ג׳ל', '5:00-5:30', '8 קצב קל'])('no length of the run in "%s": until the button', async (notes) => {
    const [step] = (await one([open(notes)])).steps;
    expect(step.durationType).toBe('open');
    expect(step.durationValue).toBeUndefined();
  });
  it('a rest until the button is a rest', async () => {
    expect((await one([run(1, 'warmup', 2000), { order: 2, type: 'rest', durationType: 'open', targetType: 'no_target', notes: '2 דקות' }, reps(6, 800, '3:40', 120, 3)])).steps[1].type).toBe('rest');
  });
});

describe('4. the easy part at the end', () => {
  const end = async (notes: string) => (await one([run(1, 'warmup', 2000), reps(6, 800, '3:40', 120, 2), run(3, 'active', 2000, notes)])).steps[2];
  it.each([['2 ק״מ שחרור', 'cooldown'], ['קל', 'cooldown'], ['2 ק״מ 5:00-5:30', 'active'], ['קצב מרתון', 'active']])('"%s" is %s, of its own length', async (notes, type) =>
    expect(await end(notes)).toMatchObject({ type, durationType: 'distance', durationValue: 2000 }));
  it('two easy halves are no cool-down', async () =>
    expect((await one([run(1, 'active', 5000, 'קל'), run(2, 'active', 5000, 'קל')])).steps.map((s) => s.type)).toEqual(['active', 'active']));
});

describe('what stands on it', () => {
  /** 6.3 km with the jog of the rests, as the app counts it. */
  const bare = () => one([reps(6, 800, '3:40', 120, 1)]);
  const ran = (km: number) => [{ id: 'r', start_time: '2026-12-29T06:00:00Z', distance: km * 1000, activity_name: 'Run' }];
  it('a run with a warm-up and a cool-down of its own is still that workout; a run of another length is not', async () => {
    const w = await bare();
    expect(w.expectedDistanceM).toBe(6324);
    expect(matchActivityParts(ran(9.8), [w])).toMatchObject([{ workoutKey: w.workoutKey }]);
    expect(matchActivityParts(ran(12), [w])).toEqual([]);
    const { distanceToleranceM: _t, ...asBefore } = w;
    expect(matchActivityParts(ran(9.8), [asBefore])).toEqual([]);
  });
  it('the km the coach wrote for the day are what counts, with the tolerance of always', async () => {
    const w = await one([reps(6, 800, '3:40', 120, 1)], { distanceMinKm: 8, distanceMaxKm: 9 });
    expect(w.expectedDistanceM).toBe(8500);
    expect(w.distanceToleranceM!).toBeLessThan(1000);
  });
  it('the km of an easy week are counted', async () => {
    expect(buildPlannedWorkout(await one([open('8 ק״מ קל')]), '2026-12-29')).toMatchObject({ distanceMin: 8000, distanceMax: 8000 });
  });
  it('the watch: the name, the real length, and a set that is the first step', async () => {
    const send = (w: ParsedWorkout) => JSON.parse(JSON.stringify((convertToGarminWorkout as (...a: unknown[]) => unknown)(w, null)));
    const set = send(await bare());
    expect(set.workoutName).toContain('6 × 800');
    expect(set.workoutSegments[0].workoutSteps).toHaveLength(1);
    const easy = send(await one([open('8 ק״מ קל')])).workoutSegments[0].workoutSteps[0];
    expect(easy).toMatchObject({ endCondition: { conditionTypeKey: 'distance' }, endConditionValue: 8000 });
  });
});
