import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { DEFAULT_ACADEMY_SETTINGS } from '@/lib/academy/settings';

/**
 * Item 143, round 2: the CLUB's week with a morning and an evening workout, on the run's own page, in the question after a run
 * and in the runner's list. Each also with the start days closed: exactly as before.
 */
const start = vi.hoisted(() => ({ from: null as string | null, club: null as string | null }));
vi.mock('@/lib/plans/second-workout-from', () => ({
  get SECOND_WORKOUT_FROM() { return start.from; }, SECOND_WORKOUT_SET_ON: null, SECOND_WORKOUT_SHOWN_FROM: null, SECOND_WORKOUT_SHOWN_SET_ON: null,
}));
vi.mock('@/lib/plans/second-workout-club-from', () => ({ get SECOND_WORKOUT_CLUB_FROM() { return start.club; }, SECOND_WORKOUT_CLUB_SET_ON: null }));
let mem: ReturnType<typeof createMemoryDb>;
let db: unknown = null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db ?? mem.client }));
const notifyAthlete = vi.fn(async (_o: { url: string }) => {});
vi.mock('@/lib/push', () => ({ notifyAthlete: (o: { url: string }) => notifyAthlete(o) }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => DEFAULT_ACADEMY_SETTINGS }));
vi.mock('@/lib/pace-band/server', async (orig) => ({ ...(await orig<object>()), paceBandTolerancesForActivities: async (_db: unknown, t: unknown) => t }));
vi.mock('@/lib/quality-session/server', () => ({ loadQualityWorkout: async () => ({ name: 'Intervals' }) }));
vi.mock('@/lib/academy/pairing-server', () => ({ academyTraineesNotYours: async () => [] }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: ME, isStaff: false } }), mayActFor: () => true,
  requireCallerForAthlete: async () => ({ denied: null, caller: { athleteId: ME, isStaff: false, isSuperUser: false } }),
}));

const { notifyMainWorkoutFeedback } = await import('@/lib/post-workout');
const { plannedKindForDate } = await import('@/lib/feedback/prompts-server');
const { isEitherOfTwo } = await import('@/lib/plans/run-workout');
const { qualityNames } = await import('@/lib/activities/quality-name');
const { loadFeedPlanVerdicts } = await import('@/lib/feed/plan-verdicts');
const { GET: segments } = await import('@/app/api/academy/segments/route');
const { GET: activities } = await import('@/app/api/activities/route');

const ME = '11111111-1111-4111-8111-111111111111';
const [MORNING, EVENING] = ['aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000002'];
const WEEK = '2027-01-10', TUE = '2027-01-12';
const workout = (key: string, name: string, km: number, type: string, partKind: string, pace?: number) => ({
  dayOfWeek: 2, name, workoutName: name, workoutKey: key, partKind, partIndex: Number(key[11]), distanceMinKm: km, distanceMaxKm: km,
  steps: [{ order: 1, type, durationType: 'distance', durationValue: km * 1000,
    ...(pace ? { targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace + 5 } : { targetType: 'no_target' }) }],
});
const TWO = [workout('day-2-part-1-main', 'Intervals', 10, 'interval', 'main', 280), workout('day-2-part-2-evening', 'Easy evening', 12, 'active', 'evening', 330)];
const [M, E] = ['day-2-part-1-main', 'day-2-part-2-evening'];
/** The club's day of two is told apart only with both. */
const CLOSED: Array<[string, string | null, string | null]> = [['both closed', null, null], ['only a trainee\'s own week', WEEK, null], ['only the club\'s day', null, WEEK], ['the club from a later week', WEEK, '2027-01-17']];
const open = () => { start.from = start.club = WEEK; };

beforeEach(() => { start.from = start.club = null; db = null; notifyAthlete.mockClear(); });

describe('the question after a run', () => {
  const run = (id: string, at: string, km: number, garmin: number) => mem.tables.athlete_activities.push({
    id, garmin_activity_id: garmin, athlete_id: ME, activity_type: 'running', name: 'Run', start_time: `${TUE}T${at}:00`, distance: km * 1000, duration: km * 300,
  });
  const match = (activity: string, key: string) => mem.tables.activity_plan_matches.push({ activity_id: activity, workout_key: key, weekly_plan_id: 'p1' });
  const asked = async () => {
    await notifyMainWorkoutFeedback({ athleteId: ME, dateStr: TUE });
    await notifyMainWorkoutFeedback({ athleteId: ME, dateStr: TUE });
    expect(notifyAthlete).toHaveBeenCalledTimes(1); // one a day, whatever the day holds
    return new URL(notifyAthlete.mock.calls[0][0].url, 'https://x.test').searchParams.get('run');
  };
  const kind = (id?: string) => plannedKindForDate(mem.client as never, TUE, ME, id);
  beforeEach(() => {
    mem = createMemoryDb({ schema: {
      athletes: ['id', 'is_academy', 'group_id'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'status', 'week_start_date', 'created_at', 'parsed_workouts'],
      weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'source'],
      athlete_activities: ['id', 'garmin_activity_id', 'strava_activity_id', 'athlete_id', 'distance', 'activity_type', 'start_time', 'duration', 'name'],
      activity_plan_matches: ['activity_id', 'workout_key', 'weekly_plan_id'],
      feed_items: ['id', 'activity_id', 'deleted_at'],
      day_sessions: ['session_date', 'start_time', 'place', 'title', 'pack_paces', 'published_at', 'quality'],
      scheduled_notifications: ['id', 'kind', 'title_he', 'body_he', 'body_en', 'audience_type', 'audience_id', 'schedule_type', 'status', 'last_sent_at', 'sent_count', 'url'],
    } });
    mem.tables.athletes.push({ id: ME, is_academy: false, group_id: 'g' });
    mem.tables.weekly_plans.push({ id: 'p1', coach_id: COACH_ID, athlete_id: null, status: 'pushed', week_start_date: WEEK, created_at: '2027-01-09', parsed_workouts: { workouts: TWO } });
    run(MORNING, '06:00', 10, 1); run(EVENING, '19:00', 12, 2);
  });

  it.each(CLOSED)('%s: the run nearest to the whole day, and the day\'s kind for both, as before', async (_n, from, club) => {
    start.from = from; start.club = club;
    match(MORNING, M); match(EVENING, E);
    expect(await asked()).toBe(EVENING);
    expect([await kind(MORNING), await kind(EVENING)]).toEqual(['quality', 'quality']);
  });
  it('told apart: about the run of the main workout, and each run by its own', async () => {
    open(); match(MORNING, M); match(EVENING, E);
    expect(await asked()).toBe(MORNING);
    expect([await kind(MORNING), await kind(EVENING)]).toEqual(['quality', 'easy']);
  });
  it('told apart and not matched yet: the run nearest to the main workout; the day\'s kind', async () => {
    open();
    expect(await asked()).toBe(MORNING);
    expect(await kind(EVENING)).toBe('quality');
  });
  it('the quality name is the morning run\'s, not the longer evening one\'s', async () => {
    match(MORNING, M); match(EVENING, E);
    const runs = [{ id: MORNING, athlete_id: ME, start_time: `${TUE}T06:00:00`, distance: 10000 }, { id: EVENING, athlete_id: ME, start_time: `${TUE}T19:00:00`, distance: 12000 }];
    const named = async () => [...(await qualityNames(mem.client as never, runs)).keys()];
    for (const [, from, club] of CLOSED) { start.from = from; start.club = club; expect(await named()).toEqual([EVENING]); }
    open();
    expect(await named()).toEqual([MORNING]);
  });
});

describe('a run of a day of two that was matched to neither', () => {
  it('only the club\'s day of a morning and an evening, only without a match', () => {
    expect(isEitherOfTwo(TWO as never, TUE, null, false)).toBe(false);
    open();
    expect(isEitherOfTwo(TWO as never, TUE, null, false)).toBe(true);
    expect(isEitherOfTwo(TWO as never, TUE, E, false)).toBe(false);
    expect(isEitherOfTwo([TWO[0]] as never, TUE, null, false)).toBe(false);
    expect(isEitherOfTwo([TWO[0], { ...TWO[1], partKind: 'cooldown' }] as never, TUE, null, false)).toBe(false); // one practice in parts
    expect(isEitherOfTwo(TWO as never, '2027-01-13', null, false)).toBe(false);
  });
  it('a stored key that is no longer in the week is no key; a week with no keys of its own is believed', () => {
    const stale = 'day-2-part-3-single';
    expect(isEitherOfTwo(TWO as never, TUE, stale, false)).toBe(false); // start days closed
    open();
    expect(isEitherOfTwo(TWO as never, TUE, stale, false)).toBe(true);
    expect(isEitherOfTwo(TWO as never, TUE, stale, true)).toBe(true);
    const bare = TWO.map((w) => ({ ...w, workoutKey: undefined }));
    expect(isEitherOfTwo(bare as never, TUE, stale, false)).toBe(false);
    const wed = { ...TWO[0], dayOfWeek: 3, workoutKey: 'day-3-part-1-single' };
    expect(isEitherOfTwo([...TWO, wed] as never, TUE, wed.workoutKey, false)).toBe(false); // another day of the same week
  });

  let matches: unknown[] = [];
  let own: unknown[] = [];
  const act = { id: MORNING, athlete_id: ME, garmin_activity_id: 1, activity_type: 'running', start_time: `${TUE}T06:00:00Z`, distance: 10000, duration: 2820, moving_duration: 2820, average_pace: 282, laps: [] };
  const answer = (table: string, calls: Array<[string, unknown[]]>) => {
    const personal = calls.some(([m, a]) => (m === 'eq' || m === 'in') && a[0] === 'athlete_id');
    if (table === 'weekly_plans') return personal ? own : [{ id: 'p1', week_start_date: WEEK, created_at: '2027-01-09', parsed_workouts: { workouts: TWO } }];
    if (table === 'athletes') return [{ id: ME, group_id: 'g1' }];
    if (table === 'groups') return [{ id: 'g1', name: 'Group A - SUB 2:30' }];
    if (table === 'athlete_activities') return [act];
    return table === 'activity_plan_matches' ? matches : [];
  };
  const chain = (table: string, calls: Array<[string, unknown[]]>): unknown => new Proxy({}, { get(_t, p) {
    if (typeof p === 'symbol') return undefined;
    const data = () => answer(table, calls);
    if (p === 'then') return (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve({ data: data(), error: null }).then(ok, no);
    if (p === 'maybeSingle' || p === 'single') return async () => ({ data: data()[0] ?? null, error: null });
    return (...a: unknown[]) => chain(table, [...calls, [p as string, a]]);
  } });
  const matched = (key: string) => [{ activity_id: MORNING, workout_key: key, weekly_plan_id: 'p1' }];
  const page = async () => (await segments(new Request(`https://x/api/academy/segments?athleteId=${ME}&date=${TUE}&bands=1&verdict=1&activityId=${MORNING}`))).json();
  const card = async () => (await loadFeedPlanVerdicts(db as never, [act] as never, { athleteId: ME, isStaff: false } as never)).get(MORNING)?.workoutName;
  beforeEach(() => { matches = []; own = []; db = { from: (t: string) => chain(t, []) }; });

  it.each(CLOSED)('%s: by the day\'s first workout, as before', async (_n, from, club) => {
    start.from = from; start.club = club;
    expect((await page()).verdict).toMatchObject({ workoutName: 'Intervals' });
    expect(await card()).toBe('Intervals');
  });
  it('told apart: graded by neither, on its page and on its card', async () => {
    open();
    const body = await page();
    expect(body.verdict).toBeNull();
    expect(body.bands).toBeNull();
    expect(await card()).toBeUndefined();
  });
  it('matched to a workout that is gone: by the first before the start days, by neither after', async () => {
    matches = matched('day-2-part-3-single');
    expect((await page()).verdict).toMatchObject({ workoutName: 'Intervals' });
    expect(await card()).toBe('Intervals');
    open();
    expect((await page()).verdict).toBeNull();
    expect(await card()).toBeUndefined();
  });
  it('told apart and matched: by its own workout', async () => {
    open(); matches = matched(E);
    expect((await page()).verdict).toMatchObject({ workoutName: 'Easy evening' });
    expect(await card()).toBe('Easy evening');
  });
  it('a trainee\'s own week: by neither from its own start day on, and by the first before it', async () => {
    own = [{ id: 'p2', athlete_id: ME, status: 'pushed', week_start_date: WEEK, created_at: '2027-01-09', parsed_workouts: { workouts: TWO } }];
    for (const from of [null, '2027-01-17']) {
      start.from = from; start.club = WEEK;
      expect((await page()).verdict).toMatchObject({ workoutName: 'Intervals' });
      expect(await card()).toBe('Intervals');
    }
    start.from = WEEK; start.club = null; // the club's start day is not asked
    expect((await page()).verdict ?? null).toBeNull();
    expect(await card()).toBeUndefined();
  });

  describe('include=plan_slot in the runner\'s list', () => {
    const list = async (more = '&include=plan_slot') => (await (await activities(new Request(`https://x/api/activities?athleteId=${ME}&scope=self${more}`))).json()).activities[0];
    it('which workout the server matched, or none', async () => {
      open(); matches = matched(E);
      expect((await list()).plan_slot).toBe(E);
      matches = [];
      expect((await list()).plan_slot).toBeNull();
    });
    it('before the start day, and when it was not asked for: nothing', async () => {
      matches = matched(E);
      expect(await list()).not.toHaveProperty('plan_slot');
      open();
      expect(await list('')).not.toHaveProperty('plan_slot');
      expect(await list('&include=plan')).not.toHaveProperty('plan_slot');
    });
    it('a match that was not read is not "none"', async () => {
      open();
      const all = db as { from: (t: string) => unknown };
      const bad: unknown = new Proxy({}, { get: (_t, p) => (p === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'x' } }).then(ok) : () => bad) });
      db = { from: (t: string) => (t === 'activity_plan_matches' ? bad : all.from(t)) };
      expect(await list()).not.toHaveProperty('plan_slot');
    });
  });
});
