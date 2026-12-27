// An effort the coach typed in words (סף, טמפו, קצב מרתון): the runner reads it on the watch, with their pack's range beside it
// where the pack has one, and as text only. In a copy to a trainee with pace alerts, only an effort that was typed can beep.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
const sent: Array<{ workoutName: string; workoutSegments: Array<{ workoutSteps: never[] }> }> = [];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class extends FakeGarminClient { async createWorkout(x: never) { sent.push(x); return super.createWorkout(x); } },
}));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => false }));
const { startDaySessionSend } = await import('@/lib/day-session/watch');
const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');
const { convertToGarminWorkout } = await import('@/lib/garmin/converter');
const { serializeWatchWorkout } = await import('@/lib/watch/serialize');
const { parseWorkoutPlan } = await import('@/lib/ai/parser');
const { resolveWorkout } = await import('@/lib/day-session/model');
const { fromClubPaces } = await import('@/lib/academy/senior-pick');
const { resolveLibraryWorkout } = await import('@/lib/academy/library');
const { splitIntoGroups } = await import('@/lib/ai/splitGroups');
const { normalizeWorkoutParts } = await import('@/lib/plans/normalize-plan');
const { withGroupPaces } = await import('@/lib/plans/watch-paces');

const PACES = { threshold: { min: 230, max: 235 }, tempo: { min: 240, max: 250 }, marathon_pace: { min: 255, max: 260 }, easy: { min: 300, max: 330 } };
type Flat = { text?: string; target: string };
const flat = (steps: Array<{ description?: string; targetType: { workoutTargetTypeKey: string }; workoutSteps?: never[] }>): Flat[] =>
  steps.flatMap((s) => (s.workoutSteps ? flat(s.workoutSteps) : [{ text: s.description, target: s.targetType.workoutTargetTypeKey }]));
const onWatch = (x: unknown) => flat((x as (typeof sent)[number]).workoutSegments[0].workoutSteps);
const plan = async (text: string) => (await parseWorkoutPlan({ text: `יום חמישי: ${text}` })).workouts;

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); w.runner('a'); sent.length = 0; });
afterEach(() => vi.useRealTimers());

const LINES: Array<[string, string, string]> = [
  ['20 דקות סף', 'סף', '3:50-3:55'], ['5x1000 סף', 'סף', '3:50-3:55'], ['8 ק״מ טמפו', 'טמפו', '4:00-4:10'], ['3x15 דקות קצב מרתון', 'קצב מרתון', '4:15-4:20'],
];

describe.each(LINES)('%s', (line, word, range) => {
  it('a pasted plan, through the converter and to Apple', async () => {
    const [day] = await plan(line);
    for (const [profile, text] of [[{ marathonGoal: 'SUB 2:30' }, word], [PACES, `${word} ${range}`]] as const) {
      expect(onWatch(convertToGarminWorkout(day, profile as never))[0]).toEqual({ text, target: 'no.target' });
      // Never an alarm, also where alerts are on.
      expect(onWatch(convertToGarminWorkout(day, profile as never, { paceTarget: true }))[0].target).toBe('no.target');
      expect(serializeWatchWorkout(day, { paceProfile: profile as never, alerts: true }).blocks[0].steps[0]).toMatchObject({ displayName: text, alert: null });
    }
  });

  it.each([['with zone paces', true], ['without', false]])('a one-day session, sent to the watch, %s', async (_n, paces) => {
    if (paces) Object.assign(w.tables.groups[0].pace_profile as object, PACES);
    const { steps, title } = resolveWorkout({ quickText: line } as never);
    await (await startDaySessionSend({ date: dateOf(4), title, steps } as never, ['a'], null)).work;
    expect(sent).toHaveLength(1);
    expect(onWatch(sent[0])[0]).toEqual({ text: paces ? `${word} ${range}` : word, target: 'no.target' });
  });

  it('the club week, sent to the watch', async () => {
    const packs = splitIntoGroups(normalizeWorkoutParts({ workouts: await plan(line) }));
    const plannedWorkouts = withGroupPaces(packs.group2.workouts, packs);
    const r = await pushWeekToAthlete({
      supabase: w.client as never, athlete: { ...w.tables.athletes[0], groups: { pace_profile: PACES } } as never, plannedWorkouts,
      weekStartDate: WEEK, planId: w.plan(null, [], 'x'), paceTarget: false, notify: false,
    } as never);
    expect(r.status).toBe('success');
    expect(onWatch(sent[0])[0]).toEqual({ text: `${word} ${range}`, target: 'no.target' });
  });
});

describe('the word is said once', () => {
  const text = (o: object, profile: object = {}) => onWatch(convertToGarminWorkout({ dayOfWeek: 4, name: 'x', steps: [
    { order: 1, type: 'active', durationType: 'time', durationValue: 1200, targetType: 'no_target', targetZone: 'threshold', ...o } as never] }, profile as never))[0].text;
  it.each([
    ['another note', { notes: 'ג׳ל' }, 'סף ג׳ל', 'סף 3:50-3:55 ג׳ל'],
    ['a note that says it', { notes: 'בקצב סף, ג׳ל' }, 'בקצב סף, ג׳ל', '3:50-3:55 בקצב סף, ג׳ל'],
    ['a note that says it in English', { notes: 'Threshold' }, 'Threshold', '3:50-3:55 Threshold'],
    ['a longer word is not it', { notes: 'בסוף מים' }, 'סף בסוף מים', 'סף 3:50-3:55 בסוף מים'],
    ['a note with its pace', { notes: 'סף 3:52' }, 'סף 3:52', 'סף 3:52'],
  ])('%s', (_n, o, bare, ranged) => { expect(text(o)).toBe(bare); expect(text(o, PACES)).toBe(ranged); });
  it('a pack with other paces only gets the word, never another range', () => {
    expect(text({}, { easy: PACES.easy })).toBe('סף');
  });
});

// A one-day session is saved also in doubt: half marathon must not reach the watch as marathon pace.
it.each(['5km half-marathon pace', '5km half-marathon effort', '5km half-mp', '5km 1/2 marathon pace', '5 ק״מ 1/2 מרתון', '5 ק״מ קצב חצי-מרתון'])('not marathon pace on the watch: %s', async (line) => {
  const { steps, title, ask } = resolveWorkout({ quickText: line } as never);
  expect(ask).toBe(true);
  await (await startDaySessionSend({ date: dateOf(4), title, steps } as never, ['a'], null)).work;
  expect(onWatch(sent[0])[0].text).toBeUndefined();
});

it.each([['20 דקות סף', 'סף'], ['2 ק״מ חימום, 10 ק״מ קצב מרתון', 'קצב מרתון'], ['8 ק״מ טמפו', 'טמפו'], ['5x1000 סף', '5 × 1 ק״מ'], ['10 ק״מ', 'ריצה קלה']])('the name of %s', async (line, name) => {
  expect((await plan(line))[0].name).toBe(name);
});

describe('copied to a trainee with a test, pace alerts on', () => {
  const copy = (line: string) => {
    const { steps } = resolveWorkout({ quickText: line } as never);
    const book = fromClubPaces({ name: 'x', notes: null, steps }, 1 as never, 215);
    return onWatch(convertToGarminWorkout(resolveLibraryWorkout(book, { thresholdPaceSec: 270, dayOfWeek: 4 })!, {} as never, { paceTarget: true })).map((s) => s.target);
  };
  it.each([['10x400', 0], ['8 האצות של 100 מטר', 0], ['10 ק״מ', 0], ['2 ק״מ חימום, 5x1000 סף, 2 ק״מ שחרור', 1]])('%s', (line, at) => {
    const targets = copy(line);
    expect(targets.filter((t) => t === 'pace.zone')).toHaveLength(at);
  });
  it.each(['20 דקות סף', '8 ק״מ טמפו', '3x15 דקות קצב מרתון', '5x1000 3:40', '10 ק״מ קצב 5:00'])('typed: %s', (line) => expect(copy(line)[0]).toBe('pace.zone'));
});
