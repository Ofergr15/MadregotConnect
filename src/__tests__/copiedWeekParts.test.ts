// Last week copied over a week that was out: a copied workout takes no number that another workout of its day used, for the
// number is part of the key by which the watch and the run are known. The real sender on a Garmin in memory.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedWorkout } from '@/lib/ai/types';
import { FakeGarminClient, NOW, WEEK, dateOf, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'coach', isStaff: true } }) }));
const { copyLastWeek } = await import('@/lib/plan-builder/server');
const { freeCopiedParts } = await import('@/lib/plan-builder/copied-parts');
const { normalizeParsedWorkouts } = await import('@/lib/plans/normalize-plan');
const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');
const { POST } = await import('@/app/api/plan-builder/weeks/[week]/copy-last/route');

const LAST = '2026-12-13';
/** With `part`: as the builder keeps it, with a key. */
const run = (name: string, part?: number, km = 5, day = 3): ParsedWorkout => {
  const { workoutKey: _key, ...plain } = w.workout(day, name);
  return { ...plain, ...(part ? { partIndex: part, partCount: 1, workoutKey: `day-${day}-part-${part}-main`, partKind: 'main' } : {}), steps: [{ ...plain.steps[0], durationValue: km * 1000 }] } as never;
};
const rest = (day = 3): ParsedWorkout => ({ dayOfWeek: day, name: 'מנוחה', steps: [] }) as never;
const version = (week_start: string, workouts: ParsedWorkout[], o: object = {}) => {
  w.tables.weekly_plan_versions.push({ id: `v${w.tables.weekly_plan_versions.length + 1}`, week_start, version: 1, state: 'published', plan_id: `p-${week_start}`, athlete_id: null, body: { workouts }, source: null, created_by: 'coach', created_at: '2026-12-13T06:00:00Z', published_at: '2026-12-13T06:00:00Z', ...o } as never);
};
const sent = (workout_key: string) => w.tables.workout_deliveries.push({ id: workout_key, athlete_id: 'a', plan_id: `p-${WEEK}`, workout_key, workout_date: dateOf(3) } as never);
const copy = async () => (await copyLastWeek(w.client as never, WEEK, 'coach'))!;
const parts = (list: ParsedWorkout[]) => list.map((x) => [x.name, x.partIndex]);
const keys = (list: ParsedWorkout[]) => normalizeParsedWorkouts({ workouts: list }).workouts.map((x) => x.workoutKey);
const bytes = (x: unknown) => JSON.stringify(x);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  w = watchWorld();
  (w.tables as Record<string, unknown[]>).plan_edit_locks = [];
});
afterEach(() => vi.useRealTimers());

describe('an ordinary week', () => {
  it('nothing of this week was ever sent: the copy is last week byte for byte', async () => {
    const last = [run('א'), run('ב', 1, 5, 4), run('ג', 1, 5, 5), run('ד', 3, 5, 5), rest(6)];
    version(LAST, last);
    const got = await copy();
    expect(bytes(got.body)).toBe(bytes({ workouts: last }));
    expect(got).not.toHaveProperty('partsFree');
  });

  it('a day that used nothing stays byte for byte beside one that did, and so does a day with the same workout', async () => {
    const last = [run('א'), run('ב', undefined, 5, 4), run('ג', undefined, 5, 5)];
    version(LAST, last);
    version(WEEK, [run('אחר'), run('ב', undefined, 5, 4)]);
    const got = (await copy()).body.workouts;
    expect(bytes(got.slice(1))).toBe(bytes(last.slice(1)));
    expect(parts(got.slice(0, 1))).toEqual([['א', 2]]);
  });
});

describe('a day of this week that was used', () => {
  it('the workout that was run and taken out does not give its key to a copied one, which reaches the watch', async () => {
    w.runner('a');
    const plan = w.plan('a', [3], 'x');
    const send = (list: ParsedWorkout[]) => pushWeekToAthlete({
      supabase: w.client as never, athlete: { id: 'a', name: 'a', garmin_auth: { t: 1 } }, plannedWorkouts: normalizeParsedWorkouts({ workouts: list }).workouts,
      weekStartDate: WEEK, planId: plan, paceTarget: false, notify: false, cleanDayOnce: true,
    });
    const today = () => onAccount().filter((x) => x.startsWith(dateOf(3))).map((x) => x.slice(11));
    await send([run('רצו')]);
    w.tables.workout_deliveries[0].device_confirmed_at = '2026-12-23T06:00:00Z';
    version(LAST, [run('חדש', undefined, 9)]);
    version(WEEK, [run('רצו')], { plan_id: plan });

    // As it was: the copied one is taken for the one that was run.
    await send([run('חדש', undefined, 9)]);
    expect(today()).toEqual(['רצו']);
    const got = (await copy()).body.workouts;
    expect(parts(got)).toEqual([['חדש', 2]]);
    await send(got);
    expect(today()).toEqual(['חדש', 'רצו']);
    await send(got);
    expect(today()).toEqual(['חדש', 'רצו']);
  });

  it('the same workout keeps the number and the kind it had, also when it was another number last week', async () => {
    version(LAST, [run('ב', 1), run('ג', 2)]);
    version(WEEK, [run('א', 1), { ...run('ב', 2), partKind: 'evening' }]);
    const got = (await copy()).body.workouts;
    expect(keys(got)).toEqual(['day-3-part-2-evening', 'day-3-part-3-main']);
    expect(got.some((x) => x.workoutKey)).toBe(false);
  });

  it('the one that had the number last counts, not one before it', () => {
    const copied = { workouts: [run('ישן')] };
    const out = [{ workouts: [run('חדש')] }, { workouts: [run('ישן')] }];
    expect(parts(freeCopiedParts(copied, out, new Map([[3, 1]])).workouts)).toEqual([['ישן', 2]]);
  });

  it('a number that only a watch has counts too; two copied ones keep their order', async () => {
    sent('day-3-part-4-main');
    version(LAST, [run('א', 1), run('ב', 2)]);
    version(WEEK, [run('ג', 1)]);
    expect(parts((await copy()).body.workouts)).toEqual([['א', 5], ['ב', 6]]);
  });

  it('one of other paces is not the same workout', () => {
    const faster = run('א'); (faster.steps[0] as { targetPaceMinPerKm: number }).targetPaceMinPerKm = 250;
    expect(parts(freeCopiedParts({ workouts: [faster] }, [{ workouts: [run('א')] }], new Map([[3, 1]])).workouts)).toEqual([['א', 2]]);
  });

  it('done twice it is as done once, and a row of rest is not touched', () => {
    const out = [{ workouts: [run('ג')] }], used = new Map([[3, 1], [4, 2]]);
    const once = freeCopiedParts({ workouts: [run('א'), run('ב'), rest(4)] }, out, used);
    expect(parts(once.workouts)).toEqual([['א', 2], ['ב', 3], ['מנוחה', undefined]]);
    expect(freeCopiedParts(once, out, used)).toBe(once);
  });

  it('a week that was taken back used its numbers; a draft did not', async () => {
    version(LAST, [run('א'), run('ב', undefined, 5, 4)]);
    version(WEEK, [run('ג')], { state: 'unpublished' });
    version(WEEK, [run('ג'), run('ד', undefined, 5, 4)], { state: 'draft', published_at: null, version: 2 });
    expect(parts((await copy()).body.workouts)).toEqual([['א', 2], ['ב', undefined]]);
  });

  it("a trainee's: by their own row, with no version", async () => {
    w.runner('t', { is_academy: true });
    const plan = w.plan('t', [3], 'שלהם');
    w.tables.workout_deliveries.push({ id: 'd', athlete_id: 't', plan_id: plan, workout_key: 'day-3-part-1-single', workout_date: dateOf(3) } as never);
    version(LAST, [run('א'), run('ב', undefined, 5, 4)], { athlete_id: 't' });
    const got = (await copyLastWeek(w.client as never, WEEK, 'coach', 't'))!;
    expect(parts(got.body.workouts)).toEqual([['א', 2], ['ב', undefined]]);
    expect(got).toMatchObject({ copiedFrom: 'own', partsFree: true });
  });
});

it('what was used is not read: the week is copied as it came, and the answer does not say otherwise', async () => {
  const last = [run('א')];
  version(LAST, last); version(WEEK, [run('ב')]);
  const real = w.client.from;
  w.client.from = ((t: string) => { if (t === 'workout_deliveries') throw new Error('down'); return real(t); }) as never;
  const got = await copy();
  expect(bytes(got.body.workouts)).toBe(bytes(last));
  expect(got).not.toHaveProperty('partsFree');
});

it('the route says it beside the draft, not in it', async () => {
  version(LAST, [run('א')]); version(WEEK, [run('ב')]);
  const r = await POST(new Request('http://x', { method: 'POST', body: '{}' }) as never, { params: Promise.resolve({ week: WEEK }) });
  const j = await r.json();
  expect(r.status).toBe(200);
  expect(j.partsFree).toBe(true);
  expect(j.draft).not.toHaveProperty('partsFree');
});
