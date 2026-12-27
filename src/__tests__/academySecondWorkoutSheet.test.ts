import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import type { ParsedWorkout } from '@/lib/ai/types';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * A day with two workouts: GET /api/academy/workout with `workoutKey` answers that one, by its own run or none.
 * It answered the day's first, and with it the first one's run, which the runner's answer is then saved to.
 * Without a key, and in every count of the week, nothing changes.
 */

vi.setConfig({ testTimeout: 60_000 });
const COACH = uid(), RUNNER = uid(), GROUP = uid(), PLAN = uid();
const staff = { athleteId: COACH, isStaff: true, isSuperUser: true, email: '', role: 'admin', roles: ['admin'], viewingAsBy: null };
const own = { ...staff, athleteId: RUNNER, isStaff: false, isSuperUser: false, role: 'athlete', roles: ['athlete'] };
const verified = async () => ({ denied: null, caller: own });
let strengthOn = false;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<typeof import('@/lib/auth/self-or-staff')>()), resolveVerifiedCaller: () => verified(), requireCallerForAthlete: () => verified() }));
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<typeof import('@/lib/features/server')>()), isFeatureEnabled: async (key: string) => key === 'strength_training' && strengthOn }));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const WEEK = '2026-12-20', TUE = '2026-12-22', WED = '2026-12-23';
const km = (dayOfWeek: number, name: string, n: number, more: object = {}) => ({
  dayOfWeek, name, description: '', ...more,
  steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: n * 1000, targetType: 'pace', targetPaceMinPerKm: 300, targetPaceMaxPerKm: 330 }],
}) as unknown as ParsedWorkout;
const plan = (workouts: ParsedWorkout[], more: object = {}) => db.tables.weekly_plans.push({
  id: PLAN, coach_id: COACH_ID, athlete_id: RUNNER, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-19T10:00:00Z',
  parsed_workouts: normalizeParsedWorkouts({ workouts }), ...more,
});
/** Tuesday: 10 km, and a second workout of 6 km. */
const twoOnTuesday = (second: object = {}, first: object = {}) => plan([km(1, 'easy', 5), km(2, 'long one', 10, first), km(2, 'short one', 6, second)]);
const run = (hour: string, metres: number, more: object = {}) => {
  const id = uid(), duration = Math.round(metres * 0.315);
  db.tables.athlete_activities.push({
    id, athlete_id: RUNNER, start_time: `${TUE}T${hour}:00Z`, distance: metres, duration, moving_duration: duration, average_pace: 315,
    activity_type: 'running', source: 'garmin', garmin_activity_id: 9001 + db.tables.athlete_activities.length,
    laps: Array.from({ length: Math.round(metres / 1000) }, () => ({ distance: 1000, duration: 315, averagePace: 315 })), ...more,
  });
  return id;
};
const key = (i: number) => db.tables.weekly_plans[0].parsed_workouts.workouts[i].workoutKey as string;
const match = (activity: string, i: number) => db.tables.activity_plan_matches.push({
  id: uid(), activity_id: activity, athlete_id: RUNNER, weekly_plan_id: PLAN, workout_key: key(i), group_number: 1, match_method: 'auto', score: 90,
});
const get = async (workoutKey?: string, date = TUE) => {
  const { GET } = await import('@/app/api/academy/workout/route');
  const q = new URLSearchParams({ athleteId: RUNNER, date, ...(workoutKey ? { workoutKey } : {}) });
  const res = await GET(new Request(`http://x/api/academy/workout?${q}`));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, body: await res.json() as any };
};
const report = async (other?: { date: string; workoutKey: string }) => (await import('@/lib/academy/report'))
  .computeAcademyWeekAdherence({ weekStart: WEEK, onlyAthleteId: RUNNER, keepDetail: true, ...(other ? { other } : {}) });

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T09:00:00+02:00') });
  await import('@/app/api/academy/workout/route');
}, 120_000);
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
  strengthOn = false;
  db = createMemoryDb({ schema: SCHEMA });
  db.tables.groups.push({ id: GROUP, name: 'קבוצה 1', coach_id: COACH_ID });
  db.tables.athletes.push({ id: RUNNER, coach_id: COACH_ID, name: 'R', group_id: GROUP, status: 'active', approved: true, is_academy: true, garmin_auth: 'x' });
});

describe('the second workout of a day, by its key', () => {
  it('is its own sheet, with its own run', async () => {
    twoOnTuesday();
    const a = run('06:00', 10000), b = run('18:00', 6000);
    match(a, 1); match(b, 2);
    const { status, body } = await get(key(2));
    expect(status).toBe(200);
    expect(body.sheet).toMatchObject({ date: TUE, name: 'short one', activityId: b, status: { kind: 'done' }, distance: { actualM: 6000, plannedMinM: 6000 } });
    expect(body).not.toHaveProperty('notJudged');
    // Neither the laps nor the stored plan leave the server.
    expect(JSON.stringify(body)).not.toMatch(/"laps"|"efforts"|"parsed_workouts"/);
  });

  it('the runner\'s answer to it is saved to its run, and the first one\'s stays', async () => {
    twoOnTuesday();
    match(run('06:00', 10000), 1); match(run('18:00', 6000), 2);
    db.tables.workout_feedback.push({ id: uid(), athlete_id: RUNNER, garmin_activity_id: 9001, feel: 4, difficulty: 3, pain: false });
    expect((await get()).body.activity.garminId).toBe(9001);
    const second = (await get(key(2))).body;
    expect(second.activity.garminId).toBe(9002);
    expect(second.feedback).toBeNull(); // not the first one's answer
    // What the app sends: the run the sheet named.
    const { POST } = await import('@/app/api/workout-feedback/route');
    const res = await POST(new Request('http://x/api/workout-feedback', { method: 'POST', body: JSON.stringify({ athleteId: RUNNER, activityId: second.activity.garminId, feel: 1, difficulty: 6, pain: false }) }));
    expect(res.status).toBe(200);
    expect(db.tables.workout_feedback.map((r) => [r.garmin_activity_id, r.feel, r.difficulty]).sort()).toEqual([[9001, 4, 3], [9002, 1, 6]]);
  });

  it('a run nobody matched to it is not its run, and it is not "missed" either', async () => {
    twoOnTuesday();
    match(run('06:00', 10000), 1);
    const { body } = await get(key(2));
    expect(body.sheet).toMatchObject({ name: 'short one', activityId: null, status: { kind: 'upcoming' }, badge: null });
    expect(body.notJudged).toBe(true);
    expect(body.activity ?? null).toBeNull(); // no run, so no form that would save to the first one's
  });

  it('on a day with no run at all it was missed; an optional one never is', async () => {
    twoOnTuesday();
    expect((await get(key(2))).body.sheet.status).toEqual({ kind: 'missed' });
    db.tables.weekly_plans.length = 0;
    twoOnTuesday({ optional: true });
    for (const more of [() => {}, () => match(run('06:00', 10000), 1)]) {
      more(); // the same on a day somebody ran
      const { body } = await get(key(2));
      expect(body.sheet.status).toEqual({ kind: 'upcoming' });
      expect(body).not.toHaveProperty('notJudged');
    }
  });

  it('the coach\'s review of the first run is not shown on it; its own is', async () => {
    twoOnTuesday();
    const a = run('06:00', 10000), b = run('18:00', 6000);
    match(a, 1); match(b, 2);
    const review = (note: string, activity_id: string | null) => db.tables.academy_workout_feedback.push({ id: uid(), athlete_id: RUNNER, workout_date: TUE, activity_id, note, rendered: '', author_id: null, sent_at: `${TUE}T20:00:00Z` });
    review('of the first', a);
    expect((await get(key(2))).body.sheet.feedback).toBeNull();
    review('of the second', b);
    expect((await get(key(2))).body.sheet.feedback.text).toBe('of the second');
    expect((await get()).body.sheet.feedback.text).toBe('of the first');
  });

  it('a strength workout beside a run: not judged until it is logged', async () => {
    strengthOn = true;
    twoOnTuesday({ name: 'אימון כוח', steps: [] });
    match(run('06:00', 10000), 1);
    expect((await get(key(2))).body).toMatchObject({ kind: 'strength', notJudged: true });
    const s = run('18:00', 0, { activity_type: 'strength_training', duration: 2400, laps: null });
    const { body } = await get(key(2));
    expect(body).toMatchObject({ kind: 'strength', strengthActivityId: s });
    expect(body).not.toHaveProperty('notJudged');
    expect((await get()).body).not.toHaveProperty('strengthActivityId');
  });

  it('a session logged the next day, for the next day\'s strength workout, is not this one\'s too', async () => {
    strengthOn = true;
    plan([km(2, 'long one', 10), km(2, 'אימון כוח', 0, { steps: [] }), km(3, 'כוח', 0, { steps: [] })]);
    const s = run('18:00', 0, { start_time: `${WED}T18:00:00Z`, activity_type: 'strength_training', duration: 2400, laps: null });
    const { body } = await get(key(1));
    expect(body).not.toHaveProperty('strengthActivityId');
    expect(body.notJudged).toBe(true);
    expect((await get(undefined, WED)).body.strengthActivityId).toBe(s);
  });

  it('works in the club\'s week too', async () => {
    plan([km(2, 'morning', 10), km(2, 'evening', 6)], { athlete_id: null });
    expect((await get(key(1))).body.sheet.name).toBe('evening');
  });

  it('a key the day does not have is "no such workout", never another one', async () => {
    twoOnTuesday();
    expect((await get('day-2-part-9-main')).status).toBe(404);
    expect((await get(key(2), WED)).status).toBe(404);
  });
});

describe('what stays as it was', () => {
  it('no key, and the first one\'s own key, are the day\'s first workout', async () => {
    twoOnTuesday();
    match(run('06:00', 10000), 1); match(run('18:00', 6000), 2);
    const plain = await get();
    expect(plain.body.sheet).toMatchObject({ name: 'long one', distance: { actualM: 10000 } });
    expect(plain.body).not.toHaveProperty('notJudged');
    expect(await get(key(1))).toEqual(plain);
  });

  it('the week, its counts and its scores are the same with the second one asked for', async () => {
    twoOnTuesday();
    match(run('06:00', 10000), 1); match(run('18:00', 6000), 2);
    const before = await report();
    const asked = await report({ date: TUE, workoutKey: key(2) });
    expect(asked.athletes[0].other?.name).toBe('short one');
    delete asked.athletes[0].other;
    expect(asked).toEqual(before);
    expect(before.athletes[0].week.plannedCount).toBe(2);
  });
});
