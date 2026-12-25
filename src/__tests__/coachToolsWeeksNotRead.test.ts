import { beforeEach, describe, expect, it, vi } from 'vitest';
import { failingReads, filtersBy } from './helpers/failing-reads';
import { createMemoryDb } from './helpers/memory-db';
import { israelToday, planWeekStartOf } from '@/lib/utils';

/** R119-06: the coach's tools when the last weeks were not read: no suggestion and no missed week is then not "nothing to do". */

let badWeek = false;
vi.mock('@/lib/academy/report', () => ({
  computeAcademyWeekAdherence: async () => { if (badWeek) throw new Error('timeout'); return { athletes: [] }; },
}));
vi.mock('@/lib/academy/book-server', async (o) => ({
  ...(await o<object>()),
  loadTrainees: async () => [{ id: 't1', name: 'A', isAcademy: true, active: true }],
  loadTraineeWeeks: async () => ({}),
}));
vi.mock('@/lib/academy/pace-update-work', async (o) => ({ ...(await o<object>()), loadOpenPaceUpdates: async () => [] }));
vi.mock('@/lib/academy/readiness-server', async (o) => ({ ...(await o<object>()), loadReadinessInputs: async () => ({}) }));
const { buildCoachTools } = await import('@/lib/academy/coach-tools-build');

const db = createMemoryDb({ schema: {
  weekly_plans: ['id', 'athlete_id', 'week_start_date', 'status', 'parsed_workouts'],
  weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'source'],
  workout_deliveries: ['plan_id', 'athlete_id', 'status'],
  activity_plan_matches: ['weekly_plan_id', 'workout_key'],
  athletes: ['id', 'academy_joined_on', 'garmin_auth', 'has_garmin', 'strava_auth', 'has_strava', 'garmin_last_sync_at', 'strava_last_sync_at'],
} });
let ownFails = false;
let versionsFail = false;
let paceTable = '';
const tools = () => buildCoachTools(failingReads(db.client as never, (table, calls) => (versionsFail && table === 'weekly_plan_versions') || table === paceTable
  || (ownFails && table === 'weekly_plans' && filtersBy(calls, 'in', 'athlete_id'))) as never, ['t1'], { withMissedKm: false });

beforeEach(() => {
  badWeek = false; ownFails = false; versionsFail = false; paceTable = '';
  db.tables.weekly_plans.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('coach tools', () => {
  it('all read, nothing to do: no mark for the weeks', async () => {
    expect((await tools()).missing ?? []).not.toContain('weeks');
  });

  it('whose own week it was could not be read: named, once, and the rest is answered', async () => {
    ownFails = true;
    const t = await tools();
    expect(t.missing?.filter((p) => p === 'weeks')).toEqual(['weeks']);
    expect(t).toMatchObject({ pace: [], missed: [] });
  });

  it('a draft that may have been sent, and what says so was not read: named', async () => {
    db.tables.weekly_plans.push({ id: 'p', athlete_id: 't1', week_start_date: planWeekStartOf(israelToday()), status: 'draft', parsed_workouts: { workouts: [] } });
    expect((await tools()).missing ?? []).not.toContain('weeks');
    versionsFail = true;
    expect((await tools()).missing).toContain('weeks');
  });

  it.each(['academy_tests', 'academy_coach_decisions'])('%s, which a suggestion stands on, was not read: named', async (table) => {
    paceTable = table;
    expect(await tools()).toMatchObject({ pace: [], missing: ['weeks'] });
  });

  it('a graded week that failed: named', async () => {
    badWeek = true;
    expect((await tools()).missing).toContain('weeks');
  });
});
