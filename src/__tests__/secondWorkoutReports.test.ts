import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { dayPain, dayRpe, indexDays, rpeHighReason, runReport, type TraineeReportRow } from '@/lib/academy/monitoring';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * A day with two runs may hold two reports, one for each. Saving works by the row and not by a unique rule of the table,
 * so each case runs on the table as it is (one a day), with both rules beside each other, and with one a run only.
 */
vi.setConfig({ testTimeout: 60_000 });
let from: string | null = null;
let shown: string | null = null;
vi.mock('@/lib/plans/second-workout-from', () => ({ get SECOND_WORKOUT_FROM() { return from; }, get SECOND_WORKOUT_SHOWN_FROM() { return shown; } }));
const COACH = uid(), RUNNER = uid(), GROUP = uid(), PLAN = uid(), A = uid(), B = uid();
const staff = { athleteId: COACH, isStaff: true, isSuperUser: true, email: '', role: 'admin', roles: ['admin'], viewingAsBy: null };
const own = { ...staff, athleteId: RUNNER, isStaff: false, isSuperUser: false, role: 'athlete', roles: ['athlete'] };
let who: Record<string, unknown>;
const verified = async () => ({ denied: null, caller: who });
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<typeof import('@/lib/auth/self-or-staff')>()), resolveVerifiedCaller: () => verified(), requireStaffCaller: () => verified(), requireCallerForAthlete: () => verified() }));
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<typeof import('@/lib/features/server')>()), isFeatureEnabled: async (key: string) => key === 'academy_monitoring_v1' }));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const WEEK = '2026-12-27', TUE = '2026-12-29';
const DAY = ['athlete_id', 'workout_date'], PER_RUN = [...DAY, 'activity_id'];
const TABLES: Array<[string, string[][]]> = [['one a day', [DAY]], ['both rules', [DAY, PER_RUN]], ['one a run', [PER_RUN]]];
const fresh = (unique: string[][]) => {
  db = createMemoryDb({ schema: SCHEMA, unique: { academy_trainee_reports: unique } });
  db.tables.groups.push({ id: GROUP, name: 'A', coach_id: COACH_ID });
  db.tables.athletes.push({ id: RUNNER, coach_id: COACH_ID, name: 'R', group_id: GROUP, status: 'active', approved: true, is_academy: true });
  db.tables.feature_enablements.push({ feature: 'academy_report_per_run', scope_type: 'club', scope_id: '*', enabled: true });
  for (const [id, hour, metres] of [[A, '06:00', 10000], [B, '18:00', 6000]] as const) {
    db.tables.athlete_activities.push({ id, athlete_id: RUNNER, start_time: `${TUE}T${hour}:00Z`, distance: metres, duration: metres * 0.315, moving_duration: metres * 0.315, average_pace: 315, activity_type: 'running', source: 'garmin', garmin_activity_id: metres });
  }
};
const route = () => import('@/app/api/academy/self-report/route');
const save = async (activityId: string | null, rpe: number, more: object = {}) => {
  const r = await (await route()).POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ workoutDate: TUE, activityId, rpe, ...more }) }));
  return [r.status, await r.json()];
};
const kept = () => db.tables.academy_trainee_reports.map((r) => [r.activity_id, r.rpe, r.pain]);
const OK = [200, { ok: true }], REFUSED = [409, { error: 'other_run_reported', code: 'other_run_reported' }];

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T09:00:00+02:00') }); });
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => { from = WEEK; shown = null; who = own; fresh([DAY]); });

describe.each(TABLES)('saving, the table keeps %s', (name, unique) => {
  const two = name === 'one a run';
  beforeEach(() => fresh(unique));

  it('one report: saved, then corrected', async () => {
    expect(await save(A, 7, { pain: true })).toEqual(OK);
    expect(await save(A, 5)).toEqual(OK);
    expect(kept()).toEqual([[A, 5, false]]);
  });
  it('the second run\'s report never writes over the first', async () => {
    await save(A, 8, { pain: true });
    expect(await save(B, 3)).toEqual(two ? OK : REFUSED);
    expect(kept()).toEqual([[A, 8, true], ...(two ? [[B, 3, false]] : [])]);
  });
  it('nor over one without a run; that one is corrected by one without a run', async () => {
    await save(null, 8, { pain: true });
    expect(await save(B, 3)).toEqual(two ? OK : REFUSED);
    expect(await save(null, 6, { pain: true })).toEqual(OK);
    expect(kept()).toEqual([[null, 6, true], ...(two ? [[B, 3, false]] : [])]);
  });
  it('a removed run\'s report, its pain included, stays when the table takes a second one; else the new one takes its place', async () => {
    await save(A, 8, { pain: true });
    db.tables.athlete_activities.splice(0, 1);
    expect(await save(B, 3)).toEqual(OK);
    expect(kept()).toEqual(two ? [[A, 8, true], [B, 3, false]] : [[B, 3, false]]);
  });
  it('switch off: a second one is refused, whatever the table takes', async () => {
    db.tables.feature_enablements.length = 0;
    await save(A, 8, { pain: true });
    expect(await save(B, 3)).toEqual(REFUSED);
    expect(await save(A, 6, { pain: true })).toEqual(OK);
    expect(kept()).toEqual([[A, 6, true]]);
  });
  it('start day null: one report a day, a new one corrects it, as before', async () => {
    from = null;
    await save(A, 8, { pain: true });
    expect(await save(B, 3)).toEqual(OK);
    expect(await save(null, 4)).toEqual(OK);
    expect(kept()).toEqual([[null, 4, false]]);
  });
  it('the first report landed between the read and the save: the same run is corrected, another is not written over', async () => {
    for (const [id, answer] of [[A, OK], [B, two ? OK : REFUSED]] as const) {
      fresh(unique);
      const client = db.client as unknown as { from: (t: string) => { insert: (r: unknown) => unknown } };
      const real = client.from.bind(client);
      let once = true;
      vi.spyOn(client, 'from').mockImplementation((t) => {
        const q = real(t);
        const insert = q.insert.bind(q);
        if (t === 'academy_trainee_reports') q.insert = (r) => {
          if (once) { once = false; db.tables.academy_trainee_reports.push({ id: uid(), athlete_id: RUNNER, workout_date: TUE, activity_id: A, rpe: 9, pain: true }); }
          return insert(r);
        };
        return q;
      });
      expect(await save(id, 4)).toEqual(answer);
      expect(kept()).toEqual(id === A ? [[A, 4, false]] : [[A, 9, true], ...(two ? [[B, 4, false]] : [])]);
    }
  });
});

describe('reading my own', () => {
  const read = async () => (await (await route()).GET(new Request(`http://x?from=${WEEK}&to=2027-01-02`))).json();
  it('both, in the order they were written, and says that each run has its own', async () => {
    db.tables.academy_trainee_reports.push(
      { id: '1', athlete_id: RUNNER, workout_date: TUE, activity_id: B, rpe: 3, pain: false, created_at: '2026-12-29T19:00:00Z' },
      { id: '2', athlete_id: RUNNER, workout_date: TUE, activity_id: A, rpe: 8, pain: true, created_at: '2026-12-29T08:00:00Z' },
    );
    const body = await read();
    expect(body.reports.map((r: { activityId: string }) => r.activityId)).toEqual([A, B]);
    expect(body.perRun).toBe(true);
    db.tables.feature_enablements[0].enabled = false;
    expect(await read()).toEqual({ reports: body.reports });
    db.tables.feature_enablements[0].enabled = true;
    from = null;
    expect(await read()).toEqual({ reports: body.reports });
    shown = WEEK;
    expect(await read()).toEqual({ reports: body.reports });
    from = WEEK;
    expect((await read()).perRun).toBe(true);
  });
});

describe('what the coach is told', () => {
  const report = (activity_id: string | null, rpe: number, more: Partial<TraineeReportRow> = {}): TraineeReportRow => ({ workout_date: TUE, activity_id, rpe, pain: false, pain_area: null, pain_level: null, ...more });
  const hurt = { pain: true, pain_area: 'knee', pain_level: 6 };

  it('one report: the day\'s, whichever run it is about', () => {
    const day = indexDays([report(B, 6, hurt)], []);
    expect(dayRpe(day, TUE, [], [A])).toEqual({ value: 6, source: 'report' });
    expect(dayPain(day, TUE, [])).toEqual({ reported: true, level: 6, area: 'knee', reports: [] });
    expect(runReport(day, TUE, [B])).toBeNull();
  });
  it('two: each run\'s own on its own row, and pain no other row tells is on the day\'s, in either order', () => {
    const rows = [report(A, 8), report(B, 3, hurt)];
    for (const list of [rows, [...rows].reverse()]) {
      const day = indexDays(list, []);
      expect(dayRpe(day, TUE, [], [A])).toEqual({ value: 8, source: 'report' });
      expect(dayRpe(day, TUE, [])).toEqual({ value: 8, source: 'report' });
      expect(dayPain(day, TUE, [], [A], [B])).toBeNull();
      expect(dayPain(day, TUE, [], [A])).toEqual({ reported: true, level: 6, area: 'knee', reports: [] });
      expect(dayRpe(day, TUE, [], [], [A])).toEqual({ value: 3, source: 'report' });
      expect(runReport(day, TUE, [B])).toEqual({ rpe: { value: 3, source: 'report' }, pain: { reported: true, level: 6, area: 'knee', reports: [] } });
      expect(runReport(day, TUE, [A])).toEqual({ rpe: { value: 8, source: 'report' }, pain: null });
    }
  });
  it('two pains with no rows of their own: the worst is the day\'s', () => {
    expect(dayPain(indexDays([report(A, 5, { ...hurt, pain_level: null }), report(B, 5, { pain: true, pain_area: 'hip', pain_level: 2 })], []), TUE, [])).toMatchObject({ level: 2, area: 'hip' });
  });
  it('two high days: a hard run is not hidden by an easy one of the same day', () => {
    const before = report(A, 9, { workout_date: '2026-12-28' });
    for (const list of [[report(A, 9), report(B, 3)], [report(B, 3), report(A, 9)]]) {
      expect(rpeHighReason({ today: '2026-12-30', reports: [before, ...list], feedback: [] })).toEqual({ kind: 'rpeHigh', count: 2, dates: ['2026-12-28', TUE], max: 9 });
    }
  });

  it('the week board: each on its own row, and none of it to the trainee', async () => {
    const session = (name: string, n: number) => ({ dayOfWeek: 2, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: n * 1000, targetType: 'pace', targetPaceMinPerKm: 300, targetPaceMaxPerKm: 330 }] });
    fresh([PER_RUN]);
    const parsed = normalizeParsedWorkouts({ workouts: [session('long one', 10), session('short one', 6)] }) as unknown as { workouts: Array<{ workoutKey: string }> };
    db.tables.weekly_plans.push({ id: PLAN, coach_id: COACH_ID, athlete_id: RUNNER, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-19T10:00:00Z', parsed_workouts: parsed });
    [A, B].forEach((id, i) => db.tables.activity_plan_matches.push({ id: uid(), activity_id: id, athlete_id: RUNNER, weekly_plan_id: PLAN, workout_key: parsed.workouts[i].workoutKey, group_number: 1, match_method: 'auto', score: 90 }));
    await save(A, 8, { pain: true, painArea: 'calf', painLevel: 2 }); await save(B, 3, { pain: true, painArea: 'knee', painLevel: 6 });
    const { GET } = await import('@/app/api/academy/week-board/route');
    const board = async () => (await (await GET(new Request(`http://x/api/academy/week-board?athleteId=${RUNNER}&weekStart=${WEEK}`))).json()).workouts[0];
    expect(await board()).not.toHaveProperty('rpe');
    expect((await board()).sameDay[0]).not.toHaveProperty('pain');
    who = staff;
    const row = await board();
    expect(row).toMatchObject({ activityId: A, rpe: { value: 8 }, pain: { level: 2, area: 'calf' } });
    expect(row.sameDay[0]).toMatchObject({ activityId: B, rpe: { value: 3 }, pain: { level: 6, area: 'knee' } });
    db.tables.academy_trainee_reports.pop();
    const one = await board();
    expect(one).toMatchObject({ rpe: { value: 8 }, pain: { level: 2, area: 'calf' } });
    expect(one.sameDay[0]).not.toHaveProperty('rpe');
  });
});
