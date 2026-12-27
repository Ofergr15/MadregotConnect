import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import type { ParsedWorkout } from '@/lib/ai/types';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * Strength planned before a run on the same day. The weekly report has figures only, so it grades the run.
 * Every screen that shows the day's workout, the trainee's home first, still has the day's first one.
 */
vi.setConfig({ testTimeout: 60_000 });
const RUNNER = uid(), GROUP = uid(), PLAN = uid(), WEEK = '2026-12-20', TUE = '2026-12-22';
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), requireAcademyManager: async () => ({ denied: null }) }));

const km = (n: number) => [{ order: 1, type: 'active', durationType: 'distance', durationValue: n * 1000 }];
const minutes = (n: number) => [{ order: 1, type: 'active', durationType: 'time', durationValue: n * 60 }];
const w = (name: string, steps: object[] = [], more: object = {}) => ({ dayOfWeek: 2, name, description: '', steps, ...more }) as unknown as ParsedWorkout;
const strength = w('אימון כוח'), run = w('ריצה קלה', km(8)), second = w('ערב', km(5));
const plan = (...workouts: ParsedWorkout[]) => db.tables.weekly_plans.push({
  id: PLAN, coach_id: COACH_ID, athlete_id: RUNNER, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-19T10:00:00Z', parsed_workouts: normalizeParsedWorkouts({ workouts }),
});
const ran = (metres: number, activity_type = 'running') => db.tables.athlete_activities.push({
  id: uid(), athlete_id: RUNNER, start_time: `${TUE}T06:00:00Z`, distance: metres, duration: 1800, moving_duration: 1800, average_pace: 330, activity_type, source: 'garmin', garmin_activity_id: 9001,
});
const report = async () => (await (await import('@/lib/academy/weekly-report')).buildWeeklyReport(WEEK)).rows[0];
const home = async () => (await (await import('@/lib/academy/report')).computeAcademyWeekAdherence({ weekStart: WEEK, onlyAthleteId: RUNNER, keepDetail: true })).athletes[0].week;

beforeAll(async () => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-27T09:00:00+02:00') }); await import('@/lib/academy/weekly-report'); }, 120_000);
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
  db = createMemoryDb({ schema: SCHEMA });
  db.tables.groups.push({ id: GROUP, name: 'קבוצה 1', coach_id: COACH_ID });
  db.tables.athletes.push({ id: RUNNER, coach_id: COACH_ID, name: 'R', group_id: GROUP, status: 'active', approved: true, is_academy: true });
});

describe('strength, then a run, on one day', () => {
  it.each([['without steps', strength], ['with timed steps', w('כוח', minutes(30))]])('strength %s: 3 km of the 8 planned are graded as short, not as strength done', async (_n, first) => {
    plan(first, run); ran(3000);
    expect(await report()).toMatchObject({ plannedCount: 1, completedCount: 1, avgScore: 0, kmWeek: 3 });
  });

  it('the run as planned', async () => {
    plan(strength, run); ran(8000);
    expect(await report()).toMatchObject({ plannedCount: 1, completedCount: 1, avgScore: 1 });
  });

  it('only the strength was done: the run is missed', async () => {
    plan(strength, run); ran(0, 'strength_training');
    expect(await report()).toMatchObject({ plannedCount: 1, completedCount: 0 });
  });

  it('the preview the staff see is the mail', async () => {
    plan(strength, run); ran(3000);
    const { GET } = await import('@/app/api/academy/report-preview/route');
    const body = await (await GET(new Request(`http://x/api/academy/report-preview?weekStart=${WEEK}`))).json();
    expect(body.wouldSend).toBe(true);
    expect(body.html.match(/(?<!\d)\d+%/g)).toContain('0%');
  });

  it("the trainee's home and the day's sheet still have the strength session, one row", async () => {
    plan(strength, run); ran(3000);
    const week = await home();
    expect(week.workouts.map((x) => [x.name, x.completed])).toEqual([[strength.name, true]]);
    expect(week.workouts[0].detail?.workout.name).toBe(strength.name);
  });
});

describe('the report as before', () => {
  it.each<[string, ParsedWorkout[], number]>([
    ['two runs: the first', [run, second], 0],
    ['a run with strength in its name, then a run: the first', [w('ריצה קלה + כוח', km(5)), run], 1],
    ['strength alone', [strength], 1],
    ['required strength, then a run nobody has to do', [strength, w('ערב', km(8), { optional: true })], 1],
  ])('%s', async (_n, day, avgScore) => {
    plan(...day); ran(5000);
    expect(await report()).toMatchObject({ plannedCount: 1, completedCount: 1, avgScore });
  });
});
