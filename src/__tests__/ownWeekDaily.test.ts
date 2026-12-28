// `own_week_takes_run`, once a day: a run that waits on the club's week moves to the own week with no new run and no sync.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';

const h = vi.hoisted(() => ({ on: true, seen: [] as string[], fake: null as null | ((id: string) => Promise<unknown>), sent: [] as string[], db: null as unknown }));
vi.mock('@/lib/features/club-switch', () => ({ clubSwitchOn: async (f: string) => f === 'own_week_takes_run' && h.on }));
vi.mock('@/lib/plans/match-athlete-activities', async (o) => {
  const real = await o<typeof import('@/lib/plans/match-athlete-activities')>();
  return { ...real, matchAthleteActivities: async (db: never, id: string) => { h.seen.push(id); return h.fake ? h.fake(id) : real.matchAthleteActivities(db, id); } };
});
vi.mock('@/lib/push', async (o) => ({ ...(await o<object>()), notifyAthlete: async () => { h.sent.push('push'); }, notifyAthletes: async () => { h.sent.push('push'); return []; } }));
vi.mock('@/lib/post-workout', () => ({ notifyMainWorkoutFeedback: async () => { h.sent.push('question'); } }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db }));
vi.mock('@/lib/badges/award-engine', () => ({ checkAndAwardBadges: async () => ({ awarded: [] }) }));
vi.mock('@/lib/follows/club-sync', () => ({ reconcileClubFollows: async () => null }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/cron/auth', () => ({ cronAuthDenied: () => null }));
vi.mock('@/lib/sentry/cron', () => ({ monitorCron: (_: string, run: unknown) => run }));
const { matchAthleteActivities } = await import('@/lib/plans/match-athlete-activities');
const { matchWaitingOwnWeeks, OWN_WEEK_DAILY_CURSOR } = await import('@/lib/plans/own-week-daily');

const W = '2026-12-27', CLUB = 'p-club', A = 'a-1';
const SCHEMA = {
  athletes: ['id', 'group_id', 'coach_id', 'status'], groups: ['id', 'name'], app_settings: ['key', 'value', 'updated_at'],
  weekly_plans: ['id', 'week_start_date', 'athlete_id', 'parsed_workouts', 'created_at', 'status'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'activity_name', 'garmin_workout_id', 'provider_plan_id', 'created_at'],
  workout_deliveries: ['id', 'workout_date', 'plan_id', 'athlete_id', 'garmin_workout_id', 'workout_key', 'device_confirmed_at', 'provider', 'provider_plan_id', 'created_at'],
  activity_plan_matches: ['id', 'activity_id', 'athlete_id', 'weekly_plan_id', 'workout_key', 'group_number', 'match_method', 'score', 'evidence', 'ran_lane', 'created_at'],
};
const week = (name: string) => normalizeParsedWorkouts({ workouts: [10, 8, 12].map((k, day) => ({
  dayOfWeek: day, name: `${name}${day}`, expectedDistanceM: k * 1000, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: k * 1000, targetType: 'no_target' }],
})) }) as never;
let db: ReturnType<typeof createMemoryDb>;
let read: string[];
const ties = () => db.tables.activity_plan_matches as Array<Record<string, unknown>>;
const own = (who: string, status = 'pushed') => db.tables.weekly_plans.push({ id: `own-${who}`, week_start_date: W, athlete_id: who, parsed_workouts: week('own'), created_at: '2026-12-27T12:00:00Z', status });
const at = (iso: string) => vi.setSystemTime(new Date(iso));
/** A trainee whose Sunday run is on the club's week, and nothing since. */
const trainee = async (id: string) => {
  db.tables.athletes.push({ id, group_id: null, status: 'active' });
  db.tables.athlete_activities.push({ id: `run-${id}`, athlete_id: id, start_time: `${W}T06:00:00Z`, distance: 10_000, activity_name: 'Run' });
  await matchAthleteActivities(db.client, id);
  h.seen = [];
};

beforeEach(() => {
  Object.assign(h, { on: true, seen: [], fake: null, sent: [] });
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-27T10:00:00Z') });
  db = createMemoryDb({ schema: SCHEMA, unique: { activity_plan_matches: [['activity_id'], ['athlete_id', 'weekly_plan_id', 'workout_key']], app_settings: [['key']] } });
  h.db = db.client;
  db.tables.weekly_plans.push({ id: CLUB, week_start_date: W, athlete_id: null, parsed_workouts: week('club'), created_at: '2026-12-26T00:00:00Z', status: 'pushed' });
  read = [];
  const from = db.client.from.bind(db.client);
  db.client.from = ((t: string) => { read.push(t); return from(t); }) as never;
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the daily pass', () => {
  it('moves the run once its day is over, tells nobody, and has nothing to do the day after', async () => {
    await trainee(A); own(A);
    expect(ties()).toMatchObject([{ weekly_plan_id: CLUB }]);
    expect(await matchWaitingOwnWeeks(db.client)).toEqual({ waiting: 0, people: 0, matched: 0 });
    at('2026-12-28T03:30:00Z');
    expect(await matchWaitingOwnWeeks(db.client)).toEqual({ waiting: 1, people: 1, matched: 1 });
    expect(ties()).toMatchObject([{ activity_id: `run-${A}`, weekly_plan_id: `own-${A}` }]);
    expect(await matchWaitingOwnWeeks(db.client)).toEqual({ waiting: 0, people: 0, matched: 0 });
    expect(h.sent).toEqual([]);
    expect(db.tables.workout_deliveries).toEqual([]);
  });

  it('off: nothing is read and nobody is matched', async () => {
    await trainee(A); own(A);
    at('2026-12-28T03:30:00Z');
    h.on = false; read = [];
    expect(await matchWaitingOwnWeeks(db.client)).toBeNull();
    expect(read).toEqual([]); expect(h.seen).toEqual([]);
  });

  it('not for a tie a person made, an own week that is a draft, no own week, or a week that ended more than 7 days ago', async () => {
    for (const id of ['hand', 'draft', 'none']) await trainee(id);
    own('hand'); own('draft', 'draft');
    ties().find((t) => t.athlete_id === 'hand')!.match_method = 'manual';
    at('2026-12-28T03:30:00Z');
    expect(await matchWaitingOwnWeeks(db.client)).toMatchObject({ waiting: 0 });
    await trainee(A); own(A);
    at('2027-01-09T10:00:00Z'); expect(await matchWaitingOwnWeeks(db.client, 0)).toBeNull();
    at('2027-01-10T10:00:00Z'); expect(await matchWaitingOwnWeeks(db.client)).toMatchObject({ waiting: 0 });
    expect(h.seen).toEqual([]);
  });

  it('reads past the first page of ties', async () => {
    await trainee(A); own(A); own('busy');
    const mine = ties()[0]; mine.id = 'z';
    for (let i = 0; i < 1000; i++) ties().push({ id: `b${i}`, activity_id: `x${i}`, athlete_id: 'busy', weekly_plan_id: CLUB, workout_key: `day-6-part-${i}-single`, match_method: 'auto' });
    at('2026-12-28T03:30:00Z');
    h.fake = async () => ({});
    await matchWaitingOwnWeeks(db.client);
    expect(h.seen).toEqual([A]);
  });

  it('stops by its time, and the next pass goes on from there', async () => {
    const ids = ['a-1', 'a-2', 'a-3', 'a-4', 'a-5'];
    for (const id of ids) { await trainee(id); own(id); }
    at('2026-12-28T03:30:00Z');
    h.fake = async () => { vi.setSystemTime(Date.now() + 20_000); return {}; };
    const first = await matchWaitingOwnWeeks(db.client);
    expect(first!.people).toBeLessThan(5);
    const reached = [...h.seen]; h.seen = [];
    expect(db.tables.app_settings).toMatchObject([{ key: OWN_WEEK_DAILY_CURSOR, value: reached.at(-1) }]);
    h.fake = async () => ({});
    await matchWaitingOwnWeeks(db.client);
    expect(h.seen[0]).toBe(ids[reached.length]);
    expect(db.tables.app_settings).toMatchObject([{ value: '' }]);
  });

  it('a read that fails, or one trainee\'s match, stops neither the pass nor the job it is in', async () => {
    await trainee('a-1'); await trainee('a-2'); own('a-1'); own('a-2');
    at('2026-12-28T03:30:00Z');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.fake = async (id) => { if (id === 'a-1') throw new Error('x'); return {}; };
    expect(await matchWaitingOwnWeeks(db.client)).toEqual({ waiting: 2, people: 2, matched: 1 });
    db.client.from = (() => { throw new Error('down'); }) as never;
    expect(await matchWaitingOwnWeeks(db.client)).toEqual({ waiting: 0, people: 0, matched: 0 });
  });
});

describe('in the badge sweep', () => {
  it('runs after it; with the switch off the answer is as before', async () => {
    const { GET } = await import('@/app/api/cron/badges/route');
    const call = async () => (await (GET as (r: Request) => Promise<Response>)(new Request('http://x/api/cron/badges'))).json();
    await trainee(A); own(A);
    at('2026-12-28T03:30:00Z');
    h.on = false;
    expect(Object.keys(await call())).toEqual(['ok', 'checked', 'total', 'partial', 'awarded', 'follows']);
    expect(ties()).toMatchObject([{ weekly_plan_id: CLUB }]);
    h.on = true;
    expect((await call()).ownWeeks).toEqual({ waiting: 1, people: 1, matched: 1 });
    expect(ties()).toMatchObject([{ weekly_plan_id: `own-${A}` }]);
  });
});
