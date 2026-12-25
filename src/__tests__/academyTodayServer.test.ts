import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/**
 * lib/academy/today-server `loadTraineeToday`, called directly (the route's auth gate and
 * the day cards are tested in academyTodayRoute). What only this read can get wrong: the
 * member gate and the pre-migration athlete columns, an academy-only trainee never handed
 * the club week, the evening's tomorrow focus, the invitation as stored, the options
 * (`unread: false` never touches Stream, `write: false` writes nothing), and the parts it
 * hands the data-coverage check.
 */

const stream = vi.fn(() => { throw new Error('no Stream in tests'); });
vi.mock('@/lib/stream/server', () => ({ getStreamServerClient: () => stream() }));

const { loadTraineeToday } = await import('@/lib/academy/today-server');

// Tuesday 13 October 2026, Israel (UTC+3).
const MORNING = new Date('2026-10-13T06:42:00+03:00');
const EVENING = new Date('2026-10-13T21:00:00+03:00');
const TODAY = '2026-10-13';
const TOMORROW = '2026-10-14';
const WEEK = '2026-10-11';

const TRAINEE = uid();
const COACH = uid();
const GROUP = uid();

const ATHLETE_COLS = ['id', 'coach_id', 'name', 'gender', 'group_id', 'is_academy', 'academy_coach_id', 'academy_band_id', 'avatar_url',
  'garmin_auth', 'strava_auth', 'garmin_last_sync_at', 'garmin_auth_failed_at', 'strava_last_sync_at', 'strava_auth_failed_at'];

const SCHEMA: Record<string, string[]> = {
  athletes: ATHLETE_COLS,
  groups: ['id', 'name', 'coach_id'],
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
  workout_deliveries: ['athlete_id', 'workout_date', 'status', 'plan_id', 'workout_key'],
  athlete_wellness: ['athlete_id', 'date', 'sleep_seconds', 'resting_hr', 'fetched_at'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'activity_type', 'distance', 'duration', 'moving_duration', 'average_hr', 'max_hr', 'laps', 'splits', 'source'],
  academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'excluded_reason', 'status'],
  academy_test_invitations: ['id', 'athlete_id', 'protocol', 'proposed_slots', 'confirmed_slot', 'status', 'created_at'],
  academy_candidates: ['id', 'athlete_id'],
  academy_characterizations: ['candidate_id', 'goal_type', 'target_race', 'target_race_date'],
  academy_bands: ['id', 'band_number', 'name', 'goal', 'pace_profile'],
};

let db: ReturnType<typeof createMemoryDb>;

const pace = (sec: number) => ({ targetType: 'pace', targetPaceMinPerKm: sec, targetPaceMaxPerKm: sec });
const easy = (dayOfWeek: number, name: string, metres: number) => ({
  dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: metres, ...pace(360) }],
});

function plan(athleteId: string | null, workouts: unknown[], weekStart = WEEK) {
  db.tables.weekly_plans.push({
    id: uid(), coach_id: COACH_ID, athlete_id: athleteId, week_start_date: weekStart,
    parsed_workouts: { workouts }, status: 'pushed', created_at: '2026-10-10T10:00:00Z',
  });
}

function seed(schema: Record<string, string[]> = SCHEMA, me: Record<string, unknown> = {}) {
  db = createMemoryDb({ schema });
  db.tables.groups.push({ id: GROUP, name: 'Group B', coach_id: COACH_ID });
  db.tables.athletes.push(
    { id: TRAINEE, coach_id: COACH_ID, name: 'Shahar', gender: 'male', group_id: GROUP, is_academy: true, academy_coach_id: COACH, academy_band_id: null, avatar_url: null, ...me },
    { id: COACH, coach_id: COACH_ID, name: 'Sahar Ben Ami', gender: 'male', group_id: null, is_academy: false, academy_coach_id: null, academy_band_id: null, avatar_url: 'https://x/a.png' },
  );
}

const read = (opts: Partial<Parameters<typeof loadTraineeToday>[2]> = {}) =>
  loadTraineeToday(db.client, TRAINEE, { write: false, unread: false, now: MORNING, ...opts });

async function member(opts: Partial<Parameters<typeof loadTraineeToday>[2]> = {}) {
  const out = await read(opts);
  if (!('dayState' in out.payload)) throw new Error('expected a member payload');
  return { payload: out.payload, parts: out.parts };
}

beforeEach(() => {
  stream.mockClear();
  seed();
});

describe('the member gate', () => {
  it('an unknown athlete is "not a member", with no parts and no further reads', async () => {
    const out = await loadTraineeToday(db.client, uid(), { write: false, unread: false, now: MORNING });
    expect(out).toEqual({ payload: { isMember: false }, parts: null });
    expect(db.log).toHaveLength(1);
  });

  it('a club runner is "not a member"', async () => {
    db.tables.athletes[0].is_academy = false;
    expect(await read()).toEqual({ payload: { isMember: false }, parts: null });
  });

  it('before the academy columns, it retries with the old ones: still a member, no gender, no coach', async () => {
    seed({ ...SCHEMA, athletes: ['id', 'coach_id', 'name', 'group_id', 'is_academy', 'avatar_url'] });
    const { payload } = await member();
    expect(payload).toMatchObject({ isMember: true, athlete: { id: TRAINEE, name: 'Shahar', gender: null }, coach: null });
  });

  it('an athlete read that fails outright is an error, not "not a member"', async () => {
    seed({ ...SCHEMA, athletes: ['id'] });
    await expect(read()).rejects.toThrow('trainee record not read');
  });
});

describe('the plan rows', () => {
  it('a club-group trainee gets the club week when they have none of their own', async () => {
    plan(null, [easy(2, 'club easy', 8000)]);
    const { payload } = await member();
    expect(payload).toMatchObject({ dayState: 'workout', focus: 'today', date: TODAY, weekStart: WEEK });
  });

  it('an academy-only trainee (no group) is never handed the club week', async () => {
    seed(SCHEMA, { group_id: null });
    plan(null, [easy(2, 'club easy', 8000)]);
    const { payload } = await member();
    expect(payload).toMatchObject({ dayState: 'noPlan', card: null });
  });

  it('an academy-only trainee still gets their own week', async () => {
    seed(SCHEMA, { group_id: null });
    plan(TRAINEE, [easy(2, 'mine', 6000)]);
    const { payload } = await member();
    expect(payload.dayState).toBe('workout');
    expect(payload.card).not.toBeNull();
  });

  it('from 20:00 Israel the focus is tomorrow', async () => {
    plan(TRAINEE, [easy(2, 'today', 6000), easy(3, 'tomorrow', 10000)]);
    const { payload } = await member({ now: EVENING });
    expect(payload).toMatchObject({ focus: 'tomorrow', date: TOMORROW, dayState: 'workout' });
  });
});

describe('the coach and the invitation', () => {
  it('the paired coach, with their avatar', async () => {
    const { payload } = await member();
    expect(payload.coach).toEqual({ id: COACH, name: 'Sahar Ben Ami', avatarUrl: 'https://x/a.png' });
  });

  it('the newest open invitation, its confirmed slot winning, and non-string slots dropped', async () => {
    db.tables.academy_test_invitations.push(
      { id: uid(), athlete_id: TRAINEE, protocol: '30min', proposed_slots: ['2026-10-16T03:30:00Z'], confirmed_slot: null, status: 'proposed', created_at: '2026-10-01T09:00:00Z' },
      { id: uid(), athlete_id: TRAINEE, protocol: null, proposed_slots: [42, '2026-10-20T03:30:00Z', null], confirmed_slot: '2026-10-20T03:30:00Z', status: 'confirmed', created_at: '2026-10-12T09:00:00Z' },
    );
    const { payload } = await member();
    expect(payload.invitation).toEqual({ slot: '2026-10-20T03:30:00Z', status: 'confirmed' });
  });

  it('a done invitation, or no invitations table (before 112), is none', async () => {
    db.tables.academy_test_invitations.push({ id: uid(), athlete_id: TRAINEE, protocol: '30min', proposed_slots: ['2026-10-16T03:30:00Z'], confirmed_slot: null, status: 'done', created_at: '2026-10-12T09:00:00Z' });
    expect((await member()).payload.invitation).toBeNull();
    const schema = { ...SCHEMA };
    delete schema.academy_test_invitations;
    seed(schema);
    expect((await member()).payload.invitation).toBeNull();
  });
});

describe('the options and the parts', () => {
  it('`unread: false` never asks Stream and reads 0', async () => {
    const { payload } = await member({ unread: false });
    expect(payload.unread).toBe(0);
    expect(stream).not.toHaveBeenCalled();
  });

  it('`write: false` writes nothing, even with runs waiting to be priced', async () => {
    db.tables.academy_tests.push({ id: uid(), athlete_id: TRAINEE, test_date: '2026-09-16', protocol: '30min', duration_sec: 1800, distance_m: 7143, excluded_reason: null, status: 'approved' });
    db.tables.athlete_activities.push({
      id: uid(), athlete_id: TRAINEE, start_time: '2026-10-12T06:30:00', activity_type: 'running',
      distance: 8000, duration: 2700, moving_duration: 2700, average_hr: 145, max_hr: 178, laps: null, splits: null,
    });
    await member({ write: false });
    expect(db.log.some(l => l.op !== 'select')).toBe(false);
  });

  it('the parts are what the payload was built from: the feeds and the test state', async () => {
    db.tables.athletes[0].garmin_auth = 'blob';
    db.tables.athletes[0].garmin_last_sync_at = '2026-10-13T02:00:00Z';
    const { payload, parts } = await member();
    expect(parts!.feeds).toEqual({ run: { kind: 'ok', provider: 'garmin' }, night: { kind: 'ok', provider: 'garmin' }, canWatch: true });
    expect(payload.feed).toEqual({ run: parts!.feeds.run, night: parts!.feeds.night });
    expect(payload.canWatch).toBe(true);
    expect(payload.test).toEqual(parts!.testState);
    expect(parts!.testState).toEqual({ kind: 'none' });
    expect(parts!.loads.tests).toEqual([]);
  });

  it('nothing connected: no watch, and the feed says so', async () => {
    const { payload } = await member();
    expect(payload.canWatch).toBe(false);
    expect(payload.feed).toEqual({ run: { kind: 'none' }, night: { kind: 'none' } });
  });
});
