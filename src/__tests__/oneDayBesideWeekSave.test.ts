import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import type { ParsedWorkout } from '@/lib/ai/types';
import { effortFromPace, toLibrarySteps } from '@/lib/academy/book-steps';

/**
 * A writer of one day, a copy or a re-price reads the trainee's week, waits for whoever is saving it, and then writes.
 * It wrote the week it had read before the wait, so the save it waited for was gone. Real writers over one database;
 * the other save lands when this one takes its turn, which is after its read.
 */

vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(new Date('2026-10-11T06:00:00+03:00'));
afterAll(() => { vi.useRealTimers(); });
const PREV = '2026-10-11', WEEK = '2026-10-18';

const sends = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async (o: { plannedWorkouts: ParsedWorkout[] }) => { sends.push(...o.plannedWorkouts.map((w) => w.name)); return { status: 'success' }; } }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => {}), notifyAthletes: vi.fn(async () => []) }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/ai/parser', () => ({ parseWorkoutPlan: vi.fn(), EmptyParseError: class extends Error {} }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: true }) }));
vi.mock('@/lib/academy/loop-notify', () => ({ notifyPlanSaved: async () => {}, notifyMissedWeek: async () => {}, notifyPaceUpdate: async () => {} }));
vi.mock('@/lib/stream/server', () => ({ getStreamServerClient: () => { throw new Error('none here'); } }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({
  ...(await orig<object>()),
  requireTraineeAccess: async () => ({ denied: null, caller: { athleteId: 'me', isSuperUser: true }, pair: { isAcademy: true } }),
  visibleTraineeIds: async () => null,
}));
let db: ReturnType<typeof createMemoryDb>;
/** Runs once, when a writer has just taken its turn on the week. */
let landed: null | (() => void);
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));

const dayPlan = await import('@/app/api/academy/day-plan/route');
const copyWeek = await import('@/app/api/academy/copy-week/route');
const { reresolveFuturePlans, writeWeek } = await import('@/lib/academy/coach-tools-server');
const { writeIndividualWeek } = await import('@/lib/plan-builder/server');

const A = uid(), SRC = uid();
const run = (dayOfWeek: number, name: string): ParsedWorkout => ({
  dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }],
} as ParsedWorkout);
const row = (id = A, week = WEEK) => db.tables.weekly_plans.filter((r) => r.athlete_id === id && r.week_start_date === week);
const names = () => ((row()[0]?.parsed_workouts.workouts ?? []) as ParsedWorkout[]).map((w) => `${w.dayOfWeek} ${w.name}`).sort();
const live = () => db.tables.weekly_plan_versions.filter((v) => v.athlete_id === A && v.week_start === WEEK && v.state === 'published').map((v) => (v.body.workouts as ParsedWorkout[]).map((w) => `${w.dayOfWeek} ${w.name}`).sort());
const put = (workouts: ParsedWorkout[], id = A, week = WEEK) => writeIndividualWeek(db.client as never, { athleteId: id, weekStart: week, parsed: { workouts } as never, status: 'pushed' });
/** Another coach's save, stored between this writer's read and its write. */
const meanwhile = (...workouts: ParsedWorkout[]) => { landed = () => {
  if (row()[0]) row()[0].parsed_workouts = { workouts };
  else db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: A, week_start_date: WEEK, status: 'pushed', parsed_workouts: { workouts }, created_at: '2026-10-11T00:00:00Z' });
}; };
const post = async (route: { POST: (r: Request) => Promise<Response> }, body: object) => {
  const r = await route.POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }));
  return { status: r.status, body: await r.json() };
};

beforeEach(async () => {
  landed = null;
  db = createMemoryDb({ schema: SCHEMA, unique: { weekly_plan_versions: [['week_start', 'athlete_id', 'version']] }, defaults: { weekly_plans: () => ({ id: uid(), created_at: '2026-10-01T00:00:00Z' }), weekly_plan_versions: () => ({ id: uid() }) } });
  (db.client as unknown as { rpc: unknown }).rpc = async (fn: string) => {
    if (fn === 'cron_lock_acquire') { const once = landed; landed = null; once?.(); }
    return { data: true, error: null };
  };
  for (const id of [A, SRC]) {
    db.tables.athletes.push({ id, coach_id: COACH_ID, name: id === A ? 'Ann' : 'Source', group_id: null, status: 'active', approved: true, is_academy: true, garmin_auth: { t: 1 }, has_garmin: true });
    db.tables.academy_tests.push({ id: uid(), athlete_id: id, protocol: '30min', test_date: '2026-10-01', duration_sec: 1800, distance_m: 7000, excluded_reason: null, status: 'approved' });
  }
  await put([run(0, 'sun'), run(2, 'tue')]);
  sends.length = 0;
});

describe('one day (day-plan)', () => {
  const steps = toLibrarySteps([{ kind: 'run', role: 'steady', length: { measure: 'distance', value: 5000 }, effort: effortFromPace(280, 300) }] as never);
  const send = () => post(dayPlan as never, { date: '2026-10-20', recipients: [A], workout: { name: 'mine', steps } });

  it('the other days are as the other save left them; this day is this send\'s', async () => {
    meanwhile(run(0, 'sun, theirs'), run(2, 'theirs'), run(4, 'theirs'));
    const r = await send();
    expect(r.body.results).toMatchObject([{ athleteId: A, status: 'sent' }]);
    expect(names()).toEqual(['0 sun, theirs', '2 mine', '4 theirs']);
    expect(live()).toEqual([['0 sun, theirs', '2 mine', '4 theirs']]);
    expect(sends).toEqual(['mine']);
    expect(row()[0].status).toBe('partial');
  });

  it('a day they removed stays removed', async () => {
    meanwhile(run(2, 'tue'));
    await send();
    expect(names()).toEqual(['2 mine']);
  });

  it('no week yet, and one is stored meanwhile: one row, with both', async () => {
    db.tables.weekly_plans.length = 0; db.tables.weekly_plan_versions.length = 0;
    meanwhile(run(4, 'theirs'));
    await send();
    expect(row()).toHaveLength(1);
    expect(names()).toEqual(['2 mine', '4 theirs']);
  });

  it('nobody else: as before', async () => {
    await send();
    expect(names()).toEqual(['0 sun', '2 mine']);
  });
});

describe('a whole week that was built from what was read', () => {
  const from = [run(0, 'sun'), run(2, 'tue')];
  const write = () => writeWeek(db.client as never, { athleteId: A, weekStart: WEEK, workouts: [run(0, 'sun'), run(2, 'mine')], from, pushDays: [2], enteredBy: null });

  it('a day it leaves alone is kept as it is now', async () => {
    meanwhile(run(0, 'sun, theirs'), run(2, 'tue'), run(4, 'theirs'));
    expect(await write()).toMatchObject({ status: 'sent' });
    expect(names()).toEqual(['0 sun, theirs', '2 mine', '4 theirs']);
    expect(sends).toEqual(['mine']);
  });

  it('a day both changed: nothing is written or sent, and it says which', async () => {
    meanwhile(run(0, 'sun'), run(2, 'theirs'));
    expect(await write()).toMatchObject({ status: 'failed', stage: 'save', changed: [2] });
    expect(names()).toEqual(['0 sun', '2 theirs']);
    expect(sends).toEqual([]);
  });

  it('a pace update meets any day that was changed meanwhile: the week is left as it is, and the next call prices it', async () => {
    const reps = (name: string, sec: number) => ({ ...run(2, name), steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 1000, targetType: 'pace', targetPaceMinPerKm: sec, targetPaceMaxPerKm: sec }] }) as unknown as ParsedWorkout;
    row()[0].parsed_workouts = { workouts: [run(0, 'sun'), reps('reps', 245)] };
    const update = () => reresolveFuturePlans(db.client as never, { athleteId: A, fromWeek: WEEK, thresholdSec: 257, target: { reps: -7 }, today: '2026-10-11' });
    const marks = () => (row()[0].parsed_workouts.workouts as ParsedWorkout[]).map((w) => w.paceAdjust);
    for (const now of [[run(0, 'sun'), reps('theirs', 240)], [{ ...run(0, 'sun, theirs') }, reps('reps', 245)]]) {
      row()[0].parsed_workouts = { workouts: [run(0, 'sun'), reps('reps', 245)] };
      meanwhile(...now);
      expect((await update()).unfinished).toMatchObject([{ weekStart: WEEK, stage: 'save' }]);
      expect(row()[0].parsed_workouts.workouts).toEqual(now);
      expect((await update()).unfinished).toEqual([]);
      expect(marks()).toEqual([{ reps: -7 }, { reps: -7 }]);
    }
  });
});

it('a week stored before a repair rule was added is not one that somebody changed: a pace update writes it at the first call', async () => {
  const old = { ...run(2, 'ערב - אופציה'), steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 1000, targetType: 'pace', targetPaceMinPerKm: 245, targetPaceMaxPerKm: 245 }] } as unknown as ParsedWorkout;
  row()[0].parsed_workouts = { workouts: [old] };
  const r = await reresolveFuturePlans(db.client as never, { athleteId: A, fromWeek: WEEK, thresholdSec: 257, target: { reps: -7 }, today: '2026-10-11' });
  expect(r).toMatchObject({ weeks: [WEEK], unfinished: [] });
  expect(row()[0].parsed_workouts.workouts).toMatchObject([{ optional: true, paceAdjust: { reps: -7 } }]);
});

it('a copy that asked for the check: a day changed after it, before the write, is the same refusal', async () => {
  await put([run(2, 'copied')], SRC, PREV);
  const got = await (await copyWeek.GET(new Request(`http://x?athleteId=${SRC}&weekStart=${PREV}`))).json();
  const weekVersions = Object.fromEntries(got.candidates.map((c: { id: string; weekVersions: object }) => [c.id, c.weekVersions]));
  meanwhile(run(0, 'sun'), run(2, 'theirs'));
  const r = await post(copyWeek as never, { sourceAthleteId: SRC, sourceWeek: PREV, weeks: 1, recipients: [A], mode: 'same', send: true, weekVersions });
  expect(r).toMatchObject({ status: 409, body: { code: 'week_changed', results: [{ athleteId: A, code: 'week_changed', days: [2] }] } });
  expect(names()).toEqual(['0 sun', '2 theirs']);
});
