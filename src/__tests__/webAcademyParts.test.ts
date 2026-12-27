// The rule of copied parts (lib/plan-builder/copied-parts) at the doors besides copy-last: a week read from a file on the web, and
// the academy's copies, where each trainee's own used numbers count and nobody else's. The real sender on a Garmin in memory.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedWeeklyPlan, ParsedWorkout } from '@/lib/ai/types';
import { FakeGarminClient, NOW, WEEK, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
const h = vi.hoisted(() => ({ read: null as unknown }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: vi.fn() }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { isStaff: true, athleteId: 'c' } }) }));
vi.mock('@/lib/ai/parser', async (orig) => ({ ...(await orig<object>()), parseWorkoutPlan: async () => h.read }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => true }));
vi.mock('@/lib/academy/loop-notify', () => ({ notifyPlanSaved: async () => {}, notifyMissedWeek: async () => {} }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), requireTraineeAccess: async () => ({ denied: null, caller: { athleteId: 'c', isSuperUser: false } }) }));
vi.mock('@/lib/academy/book-server', async (orig) => ({
  ...(await orig<object>()),
  loadTrainees: async (_s: unknown, ids: string[]) => ids.map((id) => ({ id, name: id, isAcademy: true, active: true, bandNumber: 4, bandThresholdSec: null, hasGarmin: true })),
}));
vi.mock('@/lib/academy/coach-tools-server', async (orig) => ({
  ...(await orig<object>()),
  loadTestBasis: async (_s: unknown, ids: string[]) => Object.fromEntries(ids.map((id) => [id, { thresholdSec: 247, testDate: '2026-10-01', source: 'test' }])),
  loadDecisions: async () => ({ stored: true, rows: [] }), recordDecision: async () => true,
}));

const { POST: copyWeekRoute } = await import('@/app/api/academy/copy-week/route');
const { POST: missedRoute } = await import('@/app/api/academy/missed-week/route');
const { POST: parseRoute } = await import('@/app/api/parse-workout/route');
const { POST: programRoute } = await import('@/app/api/plans/sync-from-program/route');
const { recordLegacyPlanWrite } = await import('@/lib/plan-builder/server');
const { normalizeParsedWorkouts } = await import('@/lib/plans/normalize-plan');
const { splitIntoGroups } = await import('@/lib/ai/splitGroups');
const { readAgain } = await import('@/lib/plan-builder/copied-parts');
const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');
const { copyWeek } = await import('@/lib/academy/coach-tools');

const LAST = '2026-12-13', NEXT = '2026-12-27';
const bytes = (x: unknown) => JSON.stringify(x);
const call = async (route: (r: never) => Promise<Response>, body: object) => { const r = await route(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }) as never); return { status: r.status, json: await r.json() }; };
const stored = (who: string | null, week: string) => (w.tables.weekly_plans.filter((p) => p.athlete_id === who && p.week_start_date === week).at(-1)?.parsed_workouts as ParsedWeeklyPlan | undefined)?.workouts ?? [];
const keys = (list: ParsedWorkout[]) => list.map((x) => `${x.name} ${x.workoutKey}`);
/** A workout of `day` in `week` that is on this one's watch, or was run. */
const sent = (who: string, week: string, day: number, part: number, plan = `gone-${who}`) => {
  const n = String(Number(week.slice(8)) + day).padStart(2, '0');
  w.tables.workout_deliveries.push({ id: `${who}-${week}-${day}-${part}`, athlete_id: who, plan_id: plan, workout_key: `day-${day}-part-${part}-main`, workout_date: `${week.slice(0, 8)}${n}`, status: 'success', workout_data: null, garmin_workout_id: null, device_confirmed_at: null } as never);
};
const row = (who: string | null, week: string, days: number[], name: string) => w.plan(who, days, name, { week_start_date: week });

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("the academy's copy to several trainees", () => {
  const copy = (o: object = {}) => call(copyWeekRoute, { sourceAthleteId: 'src', sourceWeek: WEEK, weeks: 1, recipients: ['a', 'b', 'c'], mode: 'same', send: true, ...o });
  beforeEach(() => {
    for (const id of ['src', 'a', 'b', 'c']) w.runner(id, { is_academy: true });
    row('src', WEEK, [2, 4], 'טמפו');
  });

  it('an ordinary week: nothing was used, and it is stored byte for byte as it was', async () => {
    expect((await copy()).status).toBe(200);
    const today = copyWeek({ workouts: stored('src', WEEK), sourceThresholdSec: 247, targetThresholdSec: 247, targetAdjust: {} as never, sameTrainee: false, mode: 'same' }).map((c) => c.workout);
    for (const id of ['a', 'b', 'c']) expect(bytes(stored(id, NEXT))).toBe(bytes(normalizeParsedWorkouts({ workouts: today }).workouts));
    expect(keys(stored('a', NEXT))).toEqual(['טמפו day-2-part-1-single', 'טמפו day-4-part-1-single']);
  });

  it("each one's own used numbers count, and never another one's", async () => {
    sent('a', NEXT, 2, 3, row('a', NEXT, [2], 'אחר'));
    sent('b', NEXT, 4, 1, row('b', NEXT, [4], 'אחר'));
    expect((await copy()).status).toBe(200);
    const nums = (id: string) => stored(id, NEXT).map((x) => [x.dayOfWeek, x.partIndex]);
    expect(nums('a')).toEqual([[2, 4], [4, 1]]);
    expect(nums('b')).toEqual([[2, 1], [4, 2]]);
    expect(nums('c')).toEqual([[2, 1], [4, 1]]);
  });

  it('the workout that is there already keeps its number, and the same copy again sends nothing', async () => {
    sent('a', NEXT, 2, 1, row('a', NEXT, [2], 'אחר'));
    await copy({ recipients: ['a'] });
    const first = bytes(stored('a', NEXT)), made = garmin.creates;
    expect(stored('a', NEXT)[0].partIndex).toBe(2);
    await copy({ recipients: ['a'] });
    expect(bytes(stored('a', NEXT))).toBe(first);
    expect(garmin.creates).toBe(made);
  });

  it('the week that is running: a copied workout reaches the watch beside the one that was run, and a passed day is not touched', async () => {
    w.tables.weekly_plans.length = 0;
    row('src', LAST, [1, 3], 'חדש');
    const plan = row('a', WEEK, [1, 3], 'רצו');
    w.delivery('a', plan, 3, { device_confirmed_at: '2026-12-23T06:00:00Z' });
    const passed = bytes(normalizeParsedWorkouts({ workouts: stored('a', WEEK).slice(0, 1) }).workouts);
    await copy({ sourceWeek: LAST, recipients: ['a'] });
    expect(bytes(stored('a', WEEK).slice(0, 1))).toBe(passed);
    expect(stored('a', WEEK).map((x) => [x.name, x.partIndex])).toEqual([['רצו', 1], ['חדש', 2]]);
    expect(onAccount()).toEqual(['2026-12-23 חדש', '2026-12-23 קודם']);
  });

  it("the club's week to one of them, by that one's numbers", async () => {
    row(null, NEXT, [2, 4], 'מועדון');
    sent('a', NEXT, 2, 2, row('a', NEXT, [2], 'אחר'));
    sent('b', NEXT, 4, 7, row('b', NEXT, [4], 'אחר'));
    expect((await call(copyWeekRoute, { fromClub: true, athleteId: 'a', weekStart: NEXT, send: false })).status).toBe(200);
    expect(stored('a', NEXT).map((x) => [x.dayOfWeek, x.partIndex])).toEqual([[2, 3], [4, 1]]);
  });

  it('the missed week again: the same rule, and as it was where nothing was used', async () => {
    row('a', WEEK, [2, 4], 'פוספס'); row('b', WEEK, [2, 4], 'פוספס');
    sent('a', NEXT, 2, 1, row('a', NEXT, [2], 'אחר'));
    for (const athleteId of ['a', 'b']) expect((await call(missedRoute, { athleteId, weekStart: WEEK, option: 'repeat' })).status).toBe(200);
    expect(stored('a', NEXT).map((x) => [x.dayOfWeek, x.partIndex])).toEqual([[2, 2], [4, 1]]);
    expect(keys(stored('b', NEXT))).toEqual(['פוספס day-2-part-1-single', 'פוספס day-4-part-1-single']);
  });
});

describe("the club's week read from a file", () => {
  /** As the parser answers: normalized, with every pack's pace on a step. */
  const reading = (...said: Array<string | [string, number]>) => normalizeParsedWorkouts({ workouts: said.map((one) => { const [name, km] = typeof one === 'string' ? [one, 5] : one; const { workoutKey: _key, ...x } = w.workout(3, name); return { ...x, steps: [{ ...x.steps[0], durationValue: km * 1000, group2Pace: { min: 280, max: 280 }, group3Pace: { min: 290, max: 290 } }] }; }) } as unknown as ParsedWeeklyPlan);
  /** The old planner's save: a list for each pack, and the version that is recorded of it. */
  const out = async (plan: ParsedWeeklyPlan) => {
    const parsed = normalizeParsedWorkouts(splitIntoGroups(plan));
    const planId = w.plan(null, [], '', { parsed_workouts: parsed });
    await recordLegacyPlanWrite(w.client as never, { weekStart: WEEK, parsed, status: 'pushed', planId, kind: 'plans' });
    return planId;
  };
  /** Pack 1's list of that plan, as the sender gets it. */
  const stored1 = (planId: string) => (w.tables.weekly_plans.find((p) => p.id === planId)!.parsed_workouts as { group1: ParsedWeeklyPlan }).group1.workouts;
  const photo = (o: object = {}) => call(parseRoute, { image: 'AAAA', week_start_date: WEEK, ...o });

  it('an ordinary week: the answer is the reading byte for byte', async () => {
    h.read = reading('א', 'ב');
    const got = await photo();
    expect(got.status).toBe(200);
    expect(bytes(got.json)).toBe(bytes(h.read));
  });

  it('another workout on a used day takes a free number with its key; the same one read again keeps its own', async () => {
    await out(reading('א'));
    h.read = reading(['ב', 9], 'א');
    expect(keys((await photo()).json.workouts).sort()).toEqual(['א day-3-part-1-single', 'ב day-3-part-2-main']);
    h.read = reading('א');
    expect(bytes((await photo()).json)).toBe(bytes(h.read));
  });

  it('read again with a word changed on a day that was run: the number, the kind and the mark stay, and it is not sent again', async () => {
    w.runner('a');
    const first = reading('בוקר קל');
    first.workouts[0].important = true;
    const planId = await out(first);
    const send = (list: ParsedWorkout[]) => pushWeekToAthlete({
      supabase: w.client as never, athlete: { id: 'a', name: 'a', garmin_auth: { t: 1 } }, plannedWorkouts: list,
      weekStartDate: WEEK, planId, paceTarget: false, notify: false, cleanDayOnce: true,
    });
    const today = () => onAccount().map((x) => x.slice(11));
    await send(stored1(planId));
    w.tables.workout_deliveries[0].device_confirmed_at = '2026-12-23T06:00:00Z';
    const made = garmin.creates;

    h.read = reading(['בוקר קליל', 5.2]);
    const again = (await photo()).json.workouts as ParsedWorkout[];
    expect(again).toMatchObject([{ name: 'בוקר קליל', workoutKey: 'day-3-part-1-single', important: true }]);
    await send(again);
    expect([garmin.creates, today()]).toEqual([made, ['בוקר קל']]);

    // The day grows: the one that was run stays part-1-single, and the other one is new.
    h.read = reading(['ערב', 9], ['בוקר קליל', 5.2]);
    const two = (await photo()).json.workouts as ParsedWorkout[];
    expect(keys(two).sort()).toEqual(['בוקר קליל day-3-part-1-single', 'ערב day-3-part-2-evening']);
    await send(two);
    expect([garmin.creates, today()]).toEqual([made + 1, ['בוקר קל', 'ערב']]);
  });

  it('alone on its day and clearly another one: a free number', async () => {
    await out(reading('א'));
    h.read = reading(['א', 7]);
    expect(keys((await photo()).json.workouts)).toEqual(['א day-3-part-2-single']);
  });

  it('two that fit: the nearest one, and each number once', async () => {
    await out(reading(['א', 10], ['ב', 10.6]));
    h.read = reading(['ג', 10.5], ['ד', 10.1], ['ה', 10.2]);
    expect((await photo()).json.workouts.map((x: ParsedWorkout) => [x.name, x.partIndex]).sort()).toEqual([['ג', 2], ['ד', 1], ['ה', 3]]);
  });

  it("the mark as the coach left it in this week's draft is the one that stays", async () => {
    const first = reading('א'); first.workouts[0].important = true;
    await out(first);
    const draft = reading('א'); draft.workouts[0].important = false;
    w.tables.weekly_plan_versions.push({ id: 'd', week_start: WEEK, version: 9, state: 'draft', plan_id: null, athlete_id: null, body: draft, source: null, created_by: 'c', created_at: '2026-12-22T06:00:00Z', published_at: null } as never);
    h.read = reading('א ועוד מילה');
    expect((await photo()).json.workouts).toMatchObject([{ partIndex: 1, important: false }]);
  });

  it('what is the same one when it is read again', () => {
    const one = (steps: object[], name = 'א') => ({ dayOfWeek: 3, name, steps }) as unknown as ParsedWorkout;
    const km = (v: number, type = 'active') => ({ type, durationType: 'distance', durationValue: v * 1000 });
    const min = (v: number, type = 'active') => ({ type, durationType: 'time', durationValue: v * 60 });
    const times = (repeatCount: number, ...repeatSteps: object[]) => ({ type: 'interval', repeatCount, repeatSteps });
    const same = (a: object[], b: object[]) => readAgain(one(a), one(b, 'ב')) !== null;
    expect(same([km(10)], [km(11)])).toBe(true);
    expect(same([km(10)], [km(11.2)])).toBe(false);
    expect(same([min(40)], [min(43)])).toBe(true);
    expect(same([min(40)], [km(8)])).toBe(false);
    expect(same([km(2, 'warmup'), times(6, km(1, 'interval'), min(2, 'rest'))], [km(2, 'warmup'), times(6, km(1), min(1.5, 'recovery'))])).toBe(true);
    expect(same([km(6)], [times(6, km(1))])).toBe(false);
    expect(same([km(2, 'warmup'), km(6)], [km(8)])).toBe(false);
    expect(same([km(2), min(20)], [km(2), min(40)])).toBe(false);
    // Sets: the count at most one apart, the length within 10%, one by one and in order.
    const set = (n: number, v: number) => times(n, km(v, 'interval'), min(1, 'rest'));
    expect(same([set(10, 0.4)], [set(5, 0.8)])).toBe(false);
    expect(same([set(10, 0.4)], [set(9, 0.4)])).toBe(true);
    expect(same([km(8), set(10, 0.4)], [km(8), set(8, 0.4)])).toBe(false);
    expect(same([times(6, min(3))], [times(9, min(2))])).toBe(false);
    expect(same([set(4, 1), set(4, 0.4)], [set(4, 0.4), set(4, 1)])).toBe(false);
    expect(same([set(4, 1), set(4, 0.4)], [set(4, 1.02), set(5, 0.4)])).toBe(true);
    const pyramid = (...v: number[]) => v.flatMap((x) => [km(x, 'interval'), min(2, 'rest')]);
    expect(same(pyramid(0.4, 0.8, 1.2, 0.8, 0.4), pyramid(0.4, 0.8, 1.2, 0.8, 0.4))).toBe(true);
    expect(same(pyramid(0.4, 0.8, 1.2, 0.8, 0.4), pyramid(1.2, 0.8, 0.4, 0.4, 0.8))).toBe(false);
    const open = [{ type: 'active', durationType: 'open' }];
    expect([same(open, open), readAgain(one(open), one(open))]).toEqual([false, 0]);
  });

  it('no week, or none of ours: as it was read', async () => {
    await out(reading('א'));
    h.read = reading(['ב', 9]);
    for (const week_start_date of [undefined, '2026-12-21', 'x', 7]) expect(bytes((await photo({ week_start_date })).json)).toBe(bytes(h.read));
  });

  it('what was used is not read: the reading still arrives', async () => {
    await out(reading('א'));
    h.read = reading(['ב', 9]);
    const real = w.client.from;
    w.client.from = ((t: string) => { if (t === 'weekly_plan_versions') throw new Error('down'); return real(t); }) as never;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(bytes((await photo()).json)).toBe(bytes(h.read));
  });

  it("the program file of the week: ordinary as it was, and by the week's numbers", async () => {
    const real = w.client.from;
    const program: Record<string, () => unknown> = { select: () => program, eq: () => program, maybeSingle: async () => ({ data: { training_pdf_url: 'https://x/a.pdf', date_range: '20-26' }, error: null }) };
    w.client.from = ((t: string) => (t === 'program_weeks' ? program : real(t))) as never;
    vi.stubGlobal('fetch', async () => new Response('pdf'));
    h.read = reading(['ב', 9]);
    expect(bytes((await call(programRoute, { week_start_date: WEEK })).json)).toBe(bytes({ ...(h.read as object), dateRange: '20-26' }));
    await out(reading('א'));
    const { json } = await call(programRoute, { week_start_date: WEEK });
    expect([keys(json.workouts), json.dateRange, json.partsFree]).toEqual([['ב day-3-part-2-single'], '20-26', true]);
  });
});
