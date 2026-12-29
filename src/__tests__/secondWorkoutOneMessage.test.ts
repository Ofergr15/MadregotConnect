import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/**
 * A day with two workouts, outside the week's own screens (plans/second-workout-from.ts): which of them the question
 * after a run is about, whose names the packs' and the shares' lines carry, and the report that must not write over
 * another run's. Each also with the start day null: exactly as before.
 */
const start = vi.hoisted(() => ({ from: null as string | null, shown: null as string | null, club: null as string | null }));
vi.mock('@/lib/plans/second-workout-from', () => ({
  get SECOND_WORKOUT_FROM() { return start.from; }, SECOND_WORKOUT_SET_ON: null, get SECOND_WORKOUT_SHOWN_FROM() { return start.shown; }, SECOND_WORKOUT_SHOWN_SET_ON: null,
}));
vi.mock('@/lib/plans/second-workout-club-from', () => ({ get SECOND_WORKOUT_CLUB_FROM() { return start.club; } }));
let mem: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
const notifyAthlete = vi.fn(async (_o: { url: string }) => {});
vi.mock('@/lib/push', () => ({ notifyAthlete: (o: { url: string }) => notifyAthlete(o) }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ tolerances: {} }) }));
vi.mock('@/lib/pace-band/server', () => ({ paceBandTolerancesForActivities: async (_db: unknown, t: unknown) => t }));
vi.mock('@/lib/plan-execution/resolve', () => ({ resolveExecutionVerdict: async () => null }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => false, featureKnown: async () => false }));
vi.mock('@/lib/youth/world', () => ({ youthAthleteIds: async () => ({ ids: new Set<string>(), failed: false }) }));
vi.mock('@/lib/groups/pack-history', () => ({
  noClubWeek: () => false, readPackHistory: async () => [], loadPackLanes: async () => () => 1,
}));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: ME } }) }));

const { notifyMainWorkoutFeedback } = await import('@/lib/post-workout');
const { plannedKindForDate } = await import('@/lib/feedback/prompts-server');
const { planDays } = await import('@/lib/packs/leader-status');
const { packSession } = await import('@/lib/packs/server');
const { loadSummaries } = await import('@/lib/workout-shares/server');
const { GET, POST } = await import('@/app/api/academy/self-report/route');

const ME = '11111111-1111-4111-8111-111111111111';
const [MORNING, EVENING] = ['aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000002'];
const WEEK = '2027-01-10';
const TUE = '2027-01-12';
const workout = (key: string, name: string, km: number, type = 'active', partKind = 'main') => ({
  dayOfWeek: 2, name, workoutName: name, workoutKey: key, partKind,
  steps: [{ order: 1, type, durationType: 'distance', durationValue: km * 1000, targetType: 'no_target' }],
});
const TWO = [workout('day-2-part-1-main', 'Intervals', 10, 'interval'), workout('day-2-part-2-evening', 'Easy evening', 6, 'active', 'evening')];
const plan = (athlete: string | null, workouts: unknown[]) => mem.tables.weekly_plans.push({
  id: 'p1', coach_id: COACH_ID, athlete_id: athlete, status: 'pushed', week_start_date: WEEK, created_at: '2027-01-09', parsed_workouts: { workouts },
});
const run = (id: string, start: string, km: number, garmin: number) => mem.tables.athlete_activities.push({
  id, garmin_activity_id: garmin, athlete_id: ME, activity_type: 'running', name: 'Run', start_time: `${TUE}T${start}:00`, distance: km * 1000, duration: km * 300,
});
const match = (activity: string, key: string) => mem.tables.activity_plan_matches.push({ activity_id: activity, workout_key: key, weekly_plan_id: 'p1' });

beforeEach(() => {
  start.from = null;
  start.shown = null;
  start.club = null;
  notifyAthlete.mockClear();
  mem = createMemoryDb({
    unique: { academy_trainee_reports: [['athlete_id', 'workout_date']] },
    schema: {
      athletes: ['id', 'is_academy', 'group_id'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'status', 'week_start_date', 'created_at', 'parsed_workouts'],
      weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'source'],
      athlete_activities: ['id', 'garmin_activity_id', 'strava_activity_id', 'athlete_id', 'distance', 'activity_type', 'start_time', 'duration', 'name'],
      activity_plan_matches: ['activity_id', 'workout_key', 'weekly_plan_id'],
      feed_items: ['id', 'activity_id', 'deleted_at'],
      day_sessions: ['session_date', 'start_time', 'place', 'title', 'pack_paces', 'published_at'],
      scheduled_notifications: ['id', 'kind', 'title_he', 'title_en', 'body_he', 'body_en', 'audience_type', 'audience_id', 'schedule_type', 'status', 'last_sent_at', 'sent_count', 'url'],
      academy_trainee_reports: ['id', 'athlete_id', 'workout_date', 'activity_id', 'rpe', 'effort', 'pain', 'pain_area', 'pain_level', 'note', 'read_at'],
    },
  });
  mem.tables.athletes.push({ id: ME, is_academy: true, group_id: 'g' });
});

describe('the question after a run', () => {
  const asked = async () => {
    await notifyMainWorkoutFeedback({ athleteId: ME, dateStr: TUE });
    await notifyMainWorkoutFeedback({ athleteId: ME, dateStr: TUE });
    expect(notifyAthlete).toHaveBeenCalledTimes(1); // one a day, whatever the day holds
    return new URL(notifyAthlete.mock.calls[0][0].url, 'https://x.test').searchParams.get('run');
  };
  beforeEach(() => { plan(ME, TWO); run(MORNING, '06:00', 10, 1); run(EVENING, '19:00', 12, 2); });

  it('start day null: the run nearest to both workouts together, as before', async () => {
    match(MORNING, 'day-2-part-1-main');
    expect(await asked()).toBe(EVENING);
  });
  it('told apart: the run matched to the main workout', async () => {
    start.from = WEEK; match(MORNING, 'day-2-part-1-main');
    expect(await asked()).toBe(MORNING);
  });
  it('told apart and not matched yet: the run nearest to the main workout alone', async () => {
    start.from = WEEK;
    expect(await asked()).toBe(MORNING);
  });
});

describe('the kind of workout a run was', () => {
  it('is its own workout\'s when told apart, and the day\'s otherwise', async () => {
    plan(ME, TWO); match(EVENING, 'day-2-part-2-evening');
    const kind = (id?: string) => plannedKindForDate(mem.client as never, TUE, ME, id);
    expect(await kind(EVENING)).toBe('quality');
    start.from = WEEK;
    expect(await kind(EVENING)).toBe('easy');
    expect(await kind(MORNING)).toBe('quality'); // no match: the day
    mem.tables.weekly_plans[0].athlete_id = null; // the club's week is one list for the day
    expect(await kind(EVENING)).toBe('quality');
  });
});

describe('the names of the day', () => {
  const titles = async () => {
    const share = { id: 's1', from_athlete: ME, plan_week_start: WEEK, plan_day: 2, activity_id: null };
    return [planDays(WEEK, TWO as never)[2].title, (await packSession(mem.client as never, TUE, 'g', { strict: true }))?.title,
      (await loadSummaries(mem.client as never, [share as never])).get('s1')];
  };
  it('start day null: the first one\'s, as before', async () => {
    plan(null, TWO);
    expect(await titles()).toEqual(['Intervals', 'Intervals', { title: 'Intervals', sub: '10 ק״מ' }]);
  });
  it('told apart: both, from the club\'s own date', async () => {
    plan(null, TWO); start.from = WEEK;
    expect((await titles())[0]).toBe('Intervals');
    start.club = WEEK;
    const both = 'Intervals + Easy evening';
    expect(await titles()).toEqual([both, both, { title: both, sub: null }]);
  });
  it('one practice saved in parts, or in two main parts, keeps its one name', () => {
    start.from = start.club = WEEK;
    expect(planDays(WEEK, [TWO[0], { ...TWO[1], partKind: 'main' }] as never)[2].title).toBe('Intervals');
    const parts = [workout('2-w', 'Warm-up', 2, 'warmup', 'warmup'), workout('2-m', 'Intervals', 8, 'interval'), workout('2-c', 'Cool-down', 2, 'cooldown', 'cooldown')];
    expect(planDays(WEEK, parts as never)[2].title).toBe('Warm-up');
  });
});

describe('the trainee\'s report', () => {
  const report = async (activityId: string | null, rpe: number, more = {}) => {
    const r = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ workoutDate: TUE, activityId, rpe, ...more }) }));
    return [r.status, await r.json()];
  };
  const kept = () => mem.tables.academy_trainee_reports.map((r) => [r.activity_id, r.rpe, r.pain]);
  beforeEach(() => { run(MORNING, '06:00', 10, 1); run(EVENING, '19:00', 6, 2); });

  it('start day null: the day\'s one report is written over, as before', async () => {
    await report(MORNING, 8, { pain: true });
    expect(await report(EVENING, 3)).toEqual([200, { ok: true }]);
    expect(kept()).toEqual([[EVENING, 3, false]]);
  });
  it('told apart: another run\'s report is refused and the first stays, its pain included', async () => {
    start.from = WEEK;
    expect(await report(MORNING, 8, { pain: true })).toEqual([200, { ok: true }]);
    expect(await report(EVENING, 3)).toEqual([409, { error: 'other_run_reported', code: 'other_run_reported' }]);
    expect(await report(null, 3)).toEqual([409, { error: 'other_run_reported', code: 'other_run_reported' }]);
    expect(kept()).toEqual([[MORNING, 8, true]]);
  });
  it('told apart: the same run\'s report is corrected, and so is one whose recording is gone', async () => {
    start.from = WEEK;
    await report(MORNING, 8);
    expect(await report(MORNING, 6)).toEqual([200, { ok: true }]);
    mem.tables.athlete_activities.shift();
    expect(await report(EVENING, 5)).toEqual([200, { ok: true }]);
    expect(kept()).toEqual([[EVENING, 5, false]]);
  });
});

/** Each pair of the two start days: only SECOND_WORKOUT_FROM changes what is said and what is saved. */
describe.each([
  ['neither', null, null, false], ['only shown', null, WEEK, false], ['only counted', WEEK, null, true], ['both', WEEK, WEEK, true],
  ['shown, counted from a later week', '2027-01-17', WEEK, false], ['counted, shown from a later week', WEEK, '2027-01-17', true],
] as const)('the two start days: %s', (_name, from, shown, apart) => {
  beforeEach(() => { start.from = from; start.shown = shown; });

  it('the titles in the pack and in a share', async () => {
    start.club = WEEK; // it does nothing without the other
    plan(null, TWO);
    const title = apart ? 'Intervals + Easy evening' : 'Intervals';
    expect(planDays(WEEK, TWO as never)[2].title).toBe(title);
    expect((await packSession(mem.client as never, TUE, 'g', { strict: true }))?.title).toBe(title);
    const share = { id: 's1', from_athlete: ME, plan_week_start: WEEK, plan_day: 2, activity_id: null };
    expect((await loadSummaries(mem.client as never, [share as never])).get('s1')?.title).toBe(title);
  });

  it('the question after a run', async () => {
    plan(ME, TWO); run(MORNING, '06:00', 10, 1); run(EVENING, '19:00', 12, 2); match(MORNING, 'day-2-part-1-main');
    await notifyMainWorkoutFeedback({ athleteId: ME, dateStr: TUE });
    expect(new URL(notifyAthlete.mock.calls[0][0].url, 'https://x.test').searchParams.get('run')).toBe(apart ? MORNING : EVENING);
  });

  it('a second report on the day, and whether each run has its own', async () => {
    run(MORNING, '06:00', 10, 1); run(EVENING, '19:00', 6, 2);
    const save = (activityId: string) => POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ workoutDate: TUE, activityId, rpe: 5 }) }));
    expect((await save(MORNING)).status).toBe(200);
    expect((await save(EVENING)).status).toBe(apart ? 409 : 200);
    expect(mem.tables.academy_trainee_reports.map((r) => r.activity_id)).toEqual([apart ? MORNING : EVENING]);
    expect(await (await GET(new Request(`http://x?from=${WEEK}&to=2027-01-16`))).json()).not.toHaveProperty('perRun'); // its switch is off
  });
});
