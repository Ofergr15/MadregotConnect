// A new workout that is put before one the watch already has keeps a higher number (the number is part of the key), and is still
// shown first: `dayPlace`. The numbers and the keys, so what is sent, are as without it. The real senders, in memory.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedWorkout } from '@/lib/ai/types';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
const { copyLastWeek, readWeekFreed } = await import('@/lib/plan-builder/server');
const { freeCopiedParts } = await import('@/lib/plan-builder/copied-parts');
const { weekVersionOf } = await import('@/lib/plan-builder/week-version');
const { splitIntoGroups } = await import('@/lib/ai/splitGroups');
const { normalizeParsedWorkouts } = await import('@/lib/plans/normalize-plan');
const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');
const { enqueueAppleWeek } = await import('@/lib/watch/providers/apple');
const { byDayAndPlace, dayRank } = await import('@/lib/plans/day-order');
const { placeInDay } = await import('@/lib/plans/session-label');
const { buildWeekSessions } = await import('@/lib/plans/workout-parsing');
const { selectedSessions, remapForAthlete } = await import('@/lib/plans/push-selection');
const { matchActivityParts } = await import('@/lib/plans/activity-matcher');
const { watchSentCopy } = await import('@/lib/notifications/watch-push-copy');
const { weekDays } = await import('@/lib/packs/pack-page');
const { planTokens } = await import('@/lib/plans/verify/compare');
const { buildSuggestion } = await import('@/lib/coach/week-suggestion');
const { copyWeek } = await import('@/lib/academy/coach-tools');
const { addToDay, mergeDay } = await import('@/lib/academy/day-send');
const { planWatchChanges } = await import('@/lib/watch/changes');
const { libraryWorkout } = await import('@/lib/workouts/library');

const LAST = '2026-12-13';
const run = (name: string, part?: number, km = 5, day = 3): ParsedWorkout => {
  const { workoutKey: _key, ...plain } = w.workout(day, name);
  return { ...plain, ...(part ? { partIndex: part } : {}), steps: [{ ...plain.steps[0], durationValue: km * 1000 }] } as never;
};
const version = (week_start: string, workouts: ParsedWorkout[], o: object = {}) => {
  w.tables.weekly_plan_versions.push({ id: `v${w.tables.weekly_plan_versions.length + 1}`, week_start, version: 1, state: 'published', plan_id: `p-${week_start}`, athlete_id: null, body: { workouts }, source: null, created_by: 'coach', created_at: '2026-12-13T06:00:00Z', published_at: '2026-12-13T06:00:00Z', ...o } as never);
};
const norm = (list: ParsedWorkout[]) => normalizeParsedWorkouts({ workouts: list }).workouts;
const names = (list: Array<{ name?: string }>) => list.map((x) => x.name);
const bare = (list: ParsedWorkout[]) => list.map(({ dayPlace: _p, ...x }) => x as ParsedWorkout);
/** The week that is out has "old" on Wednesday; the copy has "new" before it. */
const freed = () => norm(freeCopiedParts({ workouts: [run('new', undefined, 9), run('old')] }, [{ workouts: [run('old')] }], new Map([[3, 1]])).workouts);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  w = watchWorld();
  (w.tables as Record<string, unknown[]>).plan_edit_locks = [];
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('what is written', () => {
  it('the old one keeps its number and key, the new one a free number, and the day says which is first', () => {
    const got = freed();
    expect(got.map((x) => [x.name, x.workoutKey, x.partIndex, x.dayPlace?.place])).toEqual([['new', 'day-3-part-2-main', 2, 1], ['old', 'day-3-part-1-single', 1, 2]]);
  });

  it('last week copied, and the week read again from a file', async () => {
    version(LAST, [run('new', undefined, 9), run('old')]);
    version(WEEK, [run('old')]);
    const body = (await copyLastWeek(w.client as never, WEEK, 'coach'))!.body.workouts;
    expect([...norm(body)].sort(byDayAndPlace).map((x) => [x.name, x.partIndex])).toEqual([['new', 2], ['old', 1]]);
    const { plan } = await readWeekFreed(w.client as never, WEEK, { workouts: [run('new', undefined, 9), run('old words', undefined, 5)] });
    expect([...plan.workouts].sort(byDayAndPlace).map((x) => [x.name, x.partIndex])).toEqual([['new', 2], ['old words', 1]]);
  });

  it('nothing is written where the numbers say the same order, and a day that used none stays as it came', () => {
    const out = [{ workouts: [run('old')] }], used = new Map([[3, 1]]);
    for (const list of [[run('old'), run('new', undefined, 9)], [run('a', undefined, 7), run('b', undefined, 9)], [run('new', undefined, 9)]]) {
      expect(JSON.stringify(freeCopiedParts({ workouts: list }, out, used))).not.toContain('dayPlace');
    }
    const other = { workouts: [run('a', 2, 5, 4), run('b', 1, 5, 4)] };
    expect(freeCopiedParts(other, out, used)).toBe(other);
  });

  it('done again it is as done once, and a copy of such a day keeps its order over other numbers', () => {
    const out = [{ workouts: [run('old')] }], used = new Map([[3, 1]]);
    const once = freeCopiedParts({ workouts: [run('new', undefined, 9), run('old')] }, out, used);
    expect(freeCopiedParts(once, out, used)).toBe(once);
    const next = freeCopiedParts({ workouts: freed().reverse() }, [{ workouts: [run('other', 4, 14)] }], new Map([[3, 4]])).workouts;
    expect([...norm(next)].sort(byDayAndPlace).map((x) => x.name)).toEqual(['new', 'old']);
    // Both got new numbers, in list order; the place of the old ones is gone or written for the new ones.
    for (const x of next) expect(x.dayPlace?.part ?? x.partIndex).toBe(x.partIndex);
  });

  it('it is in the three packs of the week', () => {
    const packs = splitIntoGroups({ workouts: freed() }) as unknown as Record<string, { workouts: ParsedWorkout[] }>;
    for (const g of ['group1', 'group2', 'group3']) expect(names([...norm(packs[g].workouts)].sort(byDayAndPlace))).toEqual(['new', 'old']);
  });
});

describe('who shows a day', () => {
  // Handed over in the order of the numbers, so only the place can put "new" first.
  const day = () => freed().reverse();
  it('every one of them has the new one first', () => {
    const list = day(), [old, fresh] = list;
    expect([placeInDay(fresh, list), placeInDay(old, list), placeInDay(fresh), placeInDay(old)]).toEqual([1, 2, 1, 2]);
    expect(buildWeekSessions(list).map((s) => [s.name, s.partIndex, s.key])).toEqual([['new', 1, 'day-3-part-2-main'], ['old', 2, 'day-3-part-1-single']]);
    expect(names(selectedSessions(list, null))).toEqual(['new', 'old']);
    const { body, title } = watchSentCopy('en', list);
    expect(`${title} ${body}`).toMatch(/new[\s\S]*old/);
    expect(weekDays(WEEK, list, [])[3].title).toBe('new');
    expect(planTokens(list)[0]).toMatchObject({ n: 9000 });
    expect(buildSuggestion([{ weekStart: LAST, workouts: list, completionPct: null } as never], 'flat' as never)!.workouts.map((x) => x.name)).toEqual(['new', 'old']);
    expect(copyWeek({ workouts: list, mode: 'same', sourceThresholdSec: null, targetThresholdSec: null } as never).map((x) => x.workout.steps[0].durationValue)).toEqual([9000, 5000]);
  });

  it('a morning one before the evening one that keeps its number is the morning one', () => {
    const [old, fresh] = day();
    expect(buildWeekSessions([{ ...old, partKind: 'evening' }, fresh]).map((s) => s.kind)).toEqual(['morning', 'evening']);
  });

  it('of two alike the first run of the day is the first shown; the number that is recorded is its own', () => {
    const list = freed().map((x) => ({ ...x, steps: freed()[1].steps, expectedDistanceM: 5000, expectedDurationSec: 1350, distanceToleranceM: 400, activityNameTokens: [] }));
    const act = (id: string, hour: string) => ({ id, activity_name: 'Run', start_time: `${dateOf(3)}T${hour}:00:00`, distance: 5000, duration: 1350 }) as never;
    const got = matchActivityParts([act('am', '06'), act('pm', '18')], list, 45, { week: list });
    expect(Object.fromEntries(got.map((m) => [m.activityId, m.workoutKey]))).toEqual({ am: 'day-3-part-2-main', pm: 'day-3-part-1-single' });
  });

  it('without a place all of them are by the number, as before', () => {
    const list = bare(freed());
    expect(names([...list].sort(byDayAndPlace))).toEqual(['old', 'new']);
    expect(buildWeekSessions(list).map((s) => s.name)).toEqual(['old', 'new']);
    expect(list.map((x) => placeInDay(x, list))).toEqual([2, 1]);
  });
});

describe('a place that is no longer true', () => {
  it('moved to another day, or numbered again, by an app that keeps what it does not know: by its number', () => {
    const [fresh] = freed();
    expect(dayRank(fresh)).toBe(1);
    expect(dayRank({ ...fresh, dayOfWeek: 5 })).toBe(2);
    expect(dayRank({ ...fresh, partIndex: 7 })).toBe(7);
    expect(dayRank(remapForAthlete([fresh], { [fresh.workoutKey!]: 5 })[0])).toBe(2);
  });

  it('a workout added to such a day comes last and the two before it stay', () => {
    const got = norm(addToDay(freed(), run('third', undefined, 3), 2));
    expect(names([...got].sort(byDayAndPlace))).toEqual(['new', 'old', 'third']);
  });

  it('a day given one workout, and the library, do not keep it', () => {
    expect(libraryWorkout(freed()[0])).not.toHaveProperty('dayPlace');
    expect(JSON.stringify(addToDay([], freed()[0], 0))).not.toContain('dayPlace');
    expect(JSON.stringify(mergeDay([], freed()[0]))).not.toContain('dayPlace');
  });
});

describe('the watch', () => {
  const garminSend = (plan: string, list: ParsedWorkout[]) => pushWeekToAthlete({
    supabase: w.client as never, athlete: { id: 'a', name: 'a', garmin_auth: { t: 1 } }, plannedWorkouts: norm(list),
    weekStartDate: WEEK, planId: plan, paceTarget: false, notify: false, cleanDayOnce: true,
  });

  // A coach's send puts the picked workouts again whatever they were, so it is held beside the same sends without the place.
  it('Garmin: with the place each send makes the very calls it makes without it, and none more', async () => {
    const calls = async (as: (l: ParsedWorkout[]) => ParsedWorkout[]) => {
      w = watchWorld();
      w.runner('a');
      const plan = w.plan('a', [3], 'x');
      const said: unknown[][] = [];
      for (const m of ['createWorkout', 'scheduleWorkout', 'deleteWorkout'] as const) {
        const real = FakeGarminClient.prototype[m] as (...x: unknown[]) => unknown;
        vi.spyOn(FakeGarminClient.prototype, m).mockImplementation(function (this: unknown, ...x: unknown[]) { said.push([m, ...x]); return real.apply(this, x) as never; });
      }
      await garminSend(plan, [run('old')]);
      await garminSend(plan, as(freed()));
      await garminSend(plan, as(freed()));
      const rows = (w.tables.workout_deliveries as Array<Record<string, unknown>>).map((r) => [r.workout_key, r.workout_date, r.status, r.workout_data]);
      vi.restoreAllMocks();
      return { said, rows, there: onAccount(), creates: garmin.creates };
    };
    const without = await calls(bare), withIt = await calls((l) => l);
    expect(withIt).toEqual(without);
    expect(withIt.said.length).toBeGreaterThan(6);
    expect(withIt.there).toEqual([`${dateOf(3)} new`, `${dateOf(3)} old`]);
  });

  it('a week that is on the watches stays up to date when it has the place: nobody is offered an update', async () => {
    w.runner('a');
    const plan = w.plan(null, [3], 'x');
    const row = w.tables.weekly_plans.find((r) => r.id === plan) as { parsed_workouts: unknown };
    row.parsed_workouts = { workouts: bare(freed()) };
    await garminSend(plan, bare(freed()));
    const before = await planWatchChanges(plan, w.client as never);
    row.parsed_workouts = { workouts: freed() };
    expect(await planWatchChanges(plan, w.client as never)).toEqual(before);
    expect(before).toMatchObject({ days: [], staleAthletes: [] });
  });

  it('Apple Watch: sent without the place, then with it: all is kept', async () => {
    const send = (list: ParsedWorkout[]) => enqueueAppleWeek({ supabase: w.client as never, athlete: { id: 'a', name: 'a', max_hr_bpm: null }, plannedWorkouts: norm(list), weekStartDate: WEEK, planId: 'p', paceTarget: false } as never, NOW);
    expect(await send(bare(freed()))).toMatchObject({ inserted: 2, superseded: 0 });
    for (const r of w.tables.workout_deliveries as Array<Record<string, unknown>>) r.superseded_at ??= null;
    expect(await send(freed())).toMatchObject({ inserted: 0, kept: 2, superseded: 0 });
    expect(w.tables.workout_deliveries).toHaveLength(2);
  });

  it('the week is the same week with it: its version, by which a change is known', () => {
    expect(weekVersionOf(freed())).toBe(weekVersionOf(bare(freed())));
  });
});
