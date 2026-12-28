import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { failingReads } from './helpers/failing-reads';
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
const { forgetSentDate } = await import('@/lib/academy/sent-date');
const { clearYouthCache } = await import('@/lib/youth/world');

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
  'garmin_auth', 'strava_auth', 'garmin_last_sync_at', 'garmin_auth_failed_at', 'strava_last_sync_at', 'strava_auth_failed_at', 'is_youth'];

const SCHEMA: Record<string, string[]> = {
  athletes: ATHLETE_COLS,
  groups: ['id', 'name', 'coach_id', 'pace_profile'],
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
  weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'source'],
  activity_plan_matches: ['weekly_plan_id', 'workout_key'],
  workout_deliveries: ['athlete_id', 'workout_date', 'status', 'plan_id', 'workout_key', 'workout_data'],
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
  // The trainee's pack is the middle one by its goal, whatever its name says.
  db.tables.groups.push(...[[uid(), 'A', 'SUB 2:30'], [GROUP, 'Group B', 'SUB 2:35'], [uid(), 'C', 'SUB 2:45']].map(([id, name, marathonGoal]) => ({ id, name, coach_id: COACH_ID, pace_profile: { marathonGoal } })));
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
  clearYouthCache(); forgetSentDate();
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

describe('when it was sent (`watch_sent_date`, of the trainee)', () => {
  const FLAGS = { ...SCHEMA, athletes: [...ATHLETE_COLS, 'role'], feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'] };
  const sentToday = (o: Record<string, unknown> = {}) => {
    plan(TRAINEE, [easy(2, 'easy', 8000), easy(3, 'next', 6000)]);
    const planId = db.tables.weekly_plans.at(-1)!.id;
    for (const [workout_date, at] of [[TODAY, '2026-10-10T22:30:00Z'], [TOMORROW, '2026-10-12T08:00:00Z']]) db.tables.workout_deliveries.push({ athlete_id: TRAINEE, workout_date, status: 'success', plan_id: planId, workout_key: null, created_at: at, ...o });
  };
  const cards = async (opts = {}) => { const { payload } = await member(opts); return [payload.card, payload.next].map((c) => c && [c.onWatch, c.sentAt]); };

  it('off, or another one\'s: the answer and the read are as before, with no created_at asked for', async () => {
    seed(FLAGS); // no created_at on this table: a read that asks for it answers with no deliveries
    sentToday();
    db.tables.feature_enablements.push({ feature: 'watch_sent_date', scope_type: 'athlete', scope_id: COACH, enabled: true });
    expect((await cards())[0]).toEqual([true, undefined]);
    const said = [await member(), await member({ now: EVENING })].map((m) => m.payload);
    expect(JSON.stringify(said)).not.toContain('sentAt');
    if (process.env.OFF_ANSWER) (await import('node:fs')).writeFileSync(`${process.env.OFF_ANSWER}.home`, JSON.stringify([said, db.log.filter((q) => q.table === 'workout_deliveries')]).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'id'));
  });

  it('on: the day\'s card and the next one say when, by our own rows', async () => {
    seed({ ...FLAGS, workout_deliveries: [...SCHEMA.workout_deliveries, 'created_at'] });
    sentToday();
    db.tables.feature_enablements.push({ feature: 'watch_sent_date', scope_type: 'athlete', scope_id: TRAINEE, enabled: true });
    expect((await cards())[0]).toEqual([true, '2026-10-10T22:30:00.000Z']);
    expect((await cards({ now: EVENING }))[0]).toEqual([true, '2026-10-12T08:00:00.000Z']);
  });

  it('the switch is read once a minute, for everybody while nobody has it; a read that failed is off and is asked again', async () => {
    const asks = () => db.log.filter((q) => q.table === 'feature_enablements' && q.filters.some((f) => JSON.stringify(f).includes('watch_sent_date'))).length;
    seed({ ...FLAGS, workout_deliveries: [...SCHEMA.workout_deliveries, 'created_at'] });
    sentToday();
    await member(); await member();
    expect(asks()).toBe(1);
    db.tables.feature_enablements.push({ feature: 'watch_sent_date', scope_type: 'athlete', scope_id: TRAINEE, enabled: true });
    expect((await cards())[0]).toEqual([true, undefined]);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 });
    try {
      expect((await cards())[0]).toEqual([true, '2026-10-10T22:30:00.000Z']);
      const n = asks();
      await member();
      expect(asks()).toBe(n);
    } finally { vi.useRealTimers(); }
    forgetSentDate();
    const whole = db;
    db = { ...whole, client: failingReads(whole.client, (t) => t === 'feature_enablements') };
    expect((await cards())[0]).toEqual([true, undefined]);
    db = whole;
    expect((await cards())[0]).toEqual([true, '2026-10-10T22:30:00.000Z']);
  });

  it('on, and it did not arrive or its time is not known: nothing is said', async () => {
    for (const [o, want] of [[{ status: 'failed' }, [false, undefined]], [{ created_at: null }, [true, undefined]]] as const) {
      seed({ ...FLAGS, workout_deliveries: [...SCHEMA.workout_deliveries, 'created_at'] });
      forgetSentDate();
      sentToday(o);
      db.tables.feature_enablements.push({ feature: 'watch_sent_date', scope_type: 'athlete', scope_id: TRAINEE, enabled: true });
      expect((await cards())[0]).toEqual(want);
    }
  });
});

describe('an own week the coach took back', () => {
  /** The metres of the day's card: the club's run is 9 km, the withdrawn one 8. */
  const home = async () => (await member()).payload.card?.distanceM ?? null;
  const own = () => db.tables.weekly_plans.find((p) => p.athlete_id === TRAINEE)!;
  beforeEach(() => {
    plan(null, [easy(2, 'easy', 9000)]);
    plan(TRAINEE, [easy(2, 'easy', 8000)]);
    own().status = 'draft';
    db.tables.weekly_plan_versions.push({ id: uid(), plan_id: own().id, state: 'unpublished', week_start: WEEK, athlete_id: TRAINEE, published_at: '2026-10-10T11:00:00Z', source: { takenBackAt: '2026-10-12T00:00:00Z' } });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it("is not on the home: the club's day is, and for a trainee with no pack there is no plan", async () => {
    expect(await home()).toBe(9000);
    db.tables.athletes[0].group_id = null;
    expect(await home()).toBeNull();
  });

  it('a youth in a pack has no club day in its place, nor when their week was not written yet', async () => {
    db.tables.athletes[0].is_youth = true;
    expect(await home()).toBeNull();
    db.tables.weekly_plans.splice(1);
    expect(await home()).toBeNull();
  });

  it('sent again it is back, and so is a sent week that is being edited', async () => {
    own().status = 'pushed';
    expect(await home()).toBe(8000);
    own().status = 'draft';
    db.tables.weekly_plan_versions.length = 0;
    db.tables.workout_deliveries.push({ athlete_id: TRAINEE, workout_date: TODAY, status: 'success', plan_id: own().id, workout_key: null });
    expect(await home()).toBe(8000);
  });

  it("whose the club's week is, not read: an error only for who has no week of their own", async () => {
    own().status = 'pushed';
    const failing = failingReads(db.client, (t) => t === 'athlete_pack_history');
    const day = async () => {
      const { payload } = await loadTraineeToday(failing as never, TRAINEE, { write: false, unread: false, now: MORNING });
      return 'card' in payload ? payload.card?.distanceM : null;
    };
    expect(await day()).toBe(8000);
    db.tables.weekly_plans.splice(1);
    await expect(day()).rejects.toBeTruthy();
  });

  it('not known whether it was taken back: an error, not the club day; a race beside it is no answer', async () => {
    delete (db.tables as Record<string, unknown>).weekly_plan_versions;
    await expect(read()).rejects.toMatchObject({ name: 'PlanNotRead' });
    db.tables.weekly_plans.push({ ...own(), id: uid(), parsed_workouts: { manual: true, workouts: [easy(5, 'race', 5000)] } });
    await expect(read()).rejects.toMatchObject({ name: 'PlanNotRead' });
  });
});

describe('a failed read', () => {
  // The columns only this screen's own reads ask for.
  it.each([
    ['the plan', 'id, week_start_date, parsed_workouts, status, athlete_id, created_at'],
    ['the watch', 'workout_date, status, plan_id, workout_key, workout_data'],
    ['the invitation', 'id, athlete_id, protocol, proposed_slots, confirmed_slot, status'],
    ['the runs', 'id, start_time, distance, duration, moving_duration, activity_type, average_hr, source'],
  ])('%s: an error, not an empty day', async (_name, columns) => {
    let asked = 0;
    const db1 = failingReads(db.client, (_t, calls) => {
      const mine = calls.some(([m, a]) => m === 'select' && a[0] === columns);
      if (mine) asked += 1;
      return mine;
    });
    await expect(loadTraineeToday(db1, TRAINEE, { write: false, unread: false, now: MORNING })).rejects.toMatchObject({ code: '57014' });
    expect(asked).toBe(1);
  });

  it('nights that were not read still leave the day', async () => {
    plan(TRAINEE, [easy(2, 'easy', 8000)]);
    const db1 = failingReads(db.client, (t) => t === 'athlete_wellness');
    expect((await loadTraineeToday(db1, TRAINEE, { write: false, unread: false, now: MORNING })).payload).toMatchObject({ dayState: 'workout' });
  });
});

describe('the plan rows', () => {
  it('a club-group trainee gets the club week when they have none of their own', async () => {
    plan(null, [easy(2, 'club easy', 8000)]);
    const { payload } = await member();
    expect(payload).toMatchObject({ dayState: 'workout', focus: 'today', date: TODAY, weekStart: WEEK });
  });

  it("the club's session: at the trainee's pace; without one while the packs' goals are not clear", async () => {
    plan(null, [easy(2, 'club easy', 8000)]);
    db.tables.academy_tests.push({ id: uid(), athlete_id: TRAINEE, test_date: '2026-09-16', protocol: '30min', duration_sec: 1800, distance_m: 7143, excluded_reason: null, status: 'approved' });
    const clear = (await member()).payload.card!;
    expect(clear.paceSec).toBeGreaterThan(360);
    expect(clear.paceBasis).toBe('own');
    db.tables.groups[0].pace_profile = { marathonGoal: 'TBD' };
    const card = (await member()).payload.card!;
    expect(card).toMatchObject({ distanceM: clear.distanceM, paceSec: null, durationSec: null, expectedLoad: null, paceBasis: 'none' });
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
