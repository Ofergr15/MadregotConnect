// `match_at_publish`: the runs already stored in a week are matched when it is published. After the answer, and nothing is sent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';

const h = vi.hoisted(() => ({ on: true as boolean | 'fails', later: [] as Array<() => Promise<unknown>>, outside: false, seen: [] as string[], fake: null as null | ((id: string) => Promise<unknown>), sent: [] as string[] }));
vi.mock('next/server', async (o) => ({ ...(await o<object>()), after: (job: () => Promise<unknown>) => { if (h.outside) throw new Error('outside a request'); h.later.push(job); } }));
vi.mock('@/lib/features/club-switch', () => ({ clubSwitchOn: async (f: string) => { if (f !== 'match_at_publish') return false; if (h.on === 'fails') throw new Error('db'); return h.on; } }));
vi.mock('@/lib/plans/match-athlete-activities', async (o) => {
  const real = await o<typeof import('@/lib/plans/match-athlete-activities')>();
  return { ...real, matchAthleteActivities: async (db: never, id: string) => { h.seen.push(id); return h.fake ? h.fake(id) : real.matchAthleteActivities(db, id); } };
});
vi.mock('@/lib/push', async (o) => ({ ...(await o<object>()), notifyAthlete: async () => { h.sent.push('push'); }, notifyAthletes: async () => { h.sent.push('push'); return []; } }));
vi.mock('@/lib/post-workout', () => ({ notifyMainWorkoutFeedback: async () => { h.sent.push('question'); } }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));

const { matchAtPublish, matchPublishedWeeks, PUBLISH_MATCH_BATCH, PUBLISH_MATCH_LONG_MS, PUBLISH_MATCH_ONE_MS, PUBLISH_MATCH_PEOPLE, PUBLISH_MATCH_TOTAL_MS } = await import('@/lib/plans/match-at-publish');
const { publishVersion, recordLegacyPlanWrite, runScheduledPlanPublishes, writeIndividualWeek } = await import('@/lib/plan-builder/server');

const W = '2026-09-27', A = 'a-1', B = 'a-2';
const SCHEMA = {
  athletes: ['id', 'name', 'group_id', 'garmin_auth', 'has_garmin', 'is_academy', 'notification_prefs', 'is_test', 'status'], groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
  weekly_plans: ['id', 'coach_id', 'original_input', 'week_start_date', 'athlete_id', 'parsed_workouts', 'created_at', 'status'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'activity_name', 'activity_type', 'garmin_workout_id', 'provider_plan_id', 'created_at'],
  weekly_plan_versions: ['id', 'week_start', 'athlete_id', 'version', 'body', 'state', 'source', 'plan_id', 'publish_at', 'publish_opts', 'published_at', 'published_by', 'created_by', 'created_at'],
  plan_push_status: ['athlete_id', 'version_id', 'state', 'error_code', 'error', 'attempts', 'retry_at', 'updated_at'], plan_edit_locks: ['week_start', 'athlete_id', 'editor_id', 'editor_name', 'heartbeat_at'],
  workout_deliveries: ['id', 'plan_id', 'athlete_id', 'garmin_workout_id', 'workout_key', 'device_confirmed_at', 'provider', 'provider_plan_id', 'created_at'],
  activity_plan_matches: ['id', 'activity_id', 'athlete_id', 'weekly_plan_id', 'workout_key', 'group_number', 'match_method', 'score', 'evidence', 'ran_lane', 'created_at'],
};
const week = () => normalizeParsedWorkouts({ workouts: [10, 8, 12].map((k, day) => ({
  dayOfWeek: day, name: `d${day}`, expectedDistanceM: k * 1000, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: k * 1000, targetType: 'no_target' }],
})) }) as never;
const run = (id: string, who: string, day: string, km: number, type = 'running') => ({ id, athlete_id: who, start_time: `${day}T06:00:00Z`, distance: km * 1000, activity_name: 'Run', activity_type: type, garmin_workout_id: null, provider_plan_id: null });

let db: ReturnType<typeof createMemoryDb>;
let warned: string[];
const plan = (id: string, who: string | null, status = 'pushed') => db.tables.weekly_plans.push({ id, week_start_date: W, athlete_id: who, parsed_workouts: week(), created_at: '2026-09-29T00:00:00Z', status });
const ties = () => db.tables.activity_plan_matches as Array<Record<string, unknown>>;
const runLater = async () => { for (const job of h.later.splice(0)) await job(); };

beforeEach(() => {
  Object.assign(h, { on: true, later: [], outside: false, seen: [], fake: null, sent: [] });
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-09-30T10:00:00Z') });
  warned = [];
  vi.spyOn(console, 'warn').mockImplementation((...a) => { warned.push(a.join(' ')); });
  db = createMemoryDb({ schema: SCHEMA, unique: { activity_plan_matches: [['activity_id'], ['athlete_id', 'weekly_plan_id', 'workout_key']] }, defaults: { weekly_plans: () => ({ id: uid() }) } });
  db.tables.athletes.push({ id: A, group_id: null }, { id: B, group_id: null });
  db.tables.athlete_activities.push(run('mon', A, '2026-09-28', 8));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('what is matched', () => {
  it("a trainee's week written after the run: matched after the answer, and nobody is told", async () => {
    const r = await writeIndividualWeek(db.client, { athleteId: A, weekStart: W, parsed: week(), status: 'pushed' } as never);
    expect(r.error).toBeNull();
    expect(ties()).toEqual([]);
    await runLater();
    expect(ties()).toMatchObject([{ activity_id: 'mon', weekly_plan_id: r.planId, match_method: 'auto' }]);
    expect(h.seen).toEqual([A]);
    expect(h.sent).toEqual([]);
  });

  it('a club week: only who has a run in it. A ride, a run of another week and a person with none are left alone', async () => {
    plan('club', null);
    db.tables.athlete_activities.push(run('old', B, '2026-09-26', 8), run('next', B, '2026-10-04', 8), run('ride', B, '2026-09-28', 30, 'cycling'));
    await recordLegacyPlanWrite(db.client, { weekStart: W, athleteId: null, parsed: week(), status: 'pushed', planId: 'club', kind: 'pwa' });
    await runLater();
    expect(h.seen).toEqual([A]);
    expect(ties()).toMatchObject([{ activity_id: 'mon', weekly_plan_id: 'club' }]);
  });

  it('a publish from the builder, of the club and of one trainee', async () => {
    for (const who of [null, A]) {
      db.tables.weekly_plan_versions = [{ id: 'v1', week_start: W, athlete_id: who, version: 1, body: week(), state: 'draft', source: {}, plan_id: null, publish_at: null, publish_opts: null, published_at: null, created_by: null }];
      await publishVersion(db.client, db.tables.weekly_plan_versions[0] as never, { push: false, notify: false } as never, null);
      h.sent = [];
      await runLater();
      expect(ties().map((t) => t.activity_id), String(who)).toEqual(['mon']);
      expect(h.sent).toEqual([]);
      ties().splice(0);
      db.tables.weekly_plans.splice(0);
    }
    expect(h.seen).toEqual([A, A]);
  });

  it("a match a person set stays, and one that is still right is not written again", async () => {
    plan('club', null);
    db.tables.athlete_activities.push(run('sun', A, '2026-09-27', 10));
    await matchPublishedWeeks(db.client, [{ week: W, athleteId: null }]);
    const sun = ties().find((t) => t.activity_id === 'sun')!, mon = ties().find((t) => t.activity_id === 'mon')!;
    Object.assign(sun, { match_method: 'manual', workout_key: '2-0' });
    const was = JSON.stringify([sun, mon]);
    await matchPublishedWeeks(db.client, [{ week: W, athleteId: null }]);
    expect(JSON.stringify([ties().find((t) => t.activity_id === 'sun'), ties().find((t) => t.activity_id === 'mon')])).toBe(was);
    expect(ties()).toHaveLength(2);
  });

  it('a draft, and a week still ahead: nothing is asked for', async () => {
    await recordLegacyPlanWrite(db.client, { weekStart: W, parsed: week(), status: 'draft', planId: 'club', kind: 'pwa' });
    await writeIndividualWeek(db.client, { athleteId: A, weekStart: W, parsed: week(), status: 'draft' } as never);
    await runLater();
    expect(h.seen).toEqual([]);
    matchAtPublish(db.client, { weekStart: '2026-10-04' });
    expect(h.later).toEqual([]);
  });

  it('many writes of one request are one job, and each person is matched once', async () => {
    for (const w of [W, W, '2026-09-20']) matchAtPublish(db.client, { weekStart: w });
    matchAtPublish(db.client, { weekStart: W, athleteId: A });
    db.tables.athlete_activities.push(run('before', A, '2026-09-21', 5));
    expect(h.later).toHaveLength(1);
    await runLater();
    expect(h.seen).toEqual([A]);
    matchAtPublish(db.client, { weekStart: W });
    expect(h.later).toHaveLength(1);
  });
});

describe('off', () => {
  it.each([false, 'fails'] as const)('switch %s: nothing is read or matched', async (on) => {
    h.on = on;
    const from = vi.spyOn(db.client as { from: () => unknown }, 'from');
    expect(await matchPublishedWeeks(db.client, [{ week: W, athleteId: null }])).toEqual({ people: 0, matched: 0 });
    expect(from).not.toHaveBeenCalled();
    expect(h.seen).toEqual([]);
  });

  it('outside a request the write goes on as before', async () => {
    h.outside = true;
    expect((await writeIndividualWeek(db.client, { athleteId: A, weekStart: W, parsed: week(), status: 'pushed' } as never)).error).toBeNull();
    expect(h.seen).toEqual([]);
  });
});

describe('limits and failures', () => {
  const crowd = (n: number) => { db.tables.athlete_activities.splice(0); for (let i = 0; i < n; i++) db.tables.athlete_activities.push(run(`r${i}`, `p${i}`, '2026-09-28', 8)); };

  it('small batches, up to the cap', async () => {
    crowd(PUBLISH_MATCH_PEOPLE + 4);
    let now = 0, most = 0;
    h.fake = async () => { most = Math.max(most, ++now); await Promise.resolve(); now--; };
    expect(await matchPublishedWeeks(db.client, [{ week: W, athleteId: null }])).toEqual({ people: PUBLISH_MATCH_PEOPLE, matched: PUBLISH_MATCH_PEOPLE });
    expect(most).toBe(PUBLISH_MATCH_BATCH);
    expect(warned).toEqual(['[match-at-publish] left for the next sync 4']);
  });

  it('no new match starts after the time is up', async () => {
    crowd(10);
    h.fake = async () => { await Promise.resolve(); vi.setSystemTime(Date.now() + PUBLISH_MATCH_TOTAL_MS); };
    expect((await matchPublishedWeeks(db.client, [{ week: W, athleteId: null }])).people).toBe(PUBLISH_MATCH_BATCH);
  });

  it('one that fails stops nobody else, and only its code is logged', async () => {
    crowd(5);
    h.fake = async (id) => { if (id === 'p1') throw Object.assign(new Error('row of p1 secret'), { code: '57014' }); };
    expect(await matchPublishedWeeks(db.client, [{ week: W, athleteId: null }])).toEqual({ people: 5, matched: 4 });
    expect(warned).toEqual(['[match-at-publish] not matched 57014']);
  });

  it('one that hangs keeps its place: never more than the batch at once, also after its time', async () => {
    vi.useFakeTimers({ now: new Date('2026-09-30T10:00:00Z') });
    crowd(9);
    let running = 0, most = 0;
    h.fake = async (id) => {
      most = Math.max(most, ++running);
      await new Promise<void>((ok) => { if (id !== 'p0') setTimeout(ok, id === 'p1' ? PUBLISH_MATCH_ONE_MS + 1_000 : 5_000); });
      running--;
    };
    const job = matchPublishedWeeks(db.client, [{ week: W, athleteId: null }], PUBLISH_MATCH_LONG_MS);
    await vi.advanceTimersByTimeAsync(PUBLISH_MATCH_LONG_MS + 1);
    expect(await job).toEqual({ people: 9, matched: 7 });
    expect(most).toBe(PUBLISH_MATCH_BATCH);
    expect(running).toBe(1);
  });

  it('a week the clock publishes (cron/tick, 60 s) is left for the next sync', async () => {
    const v = { id: 'v1', week_start: W, athlete_id: A, version: 1, body: week(), state: 'scheduled', source: {}, plan_id: null, publish_at: '2026-09-30T09:59:00Z', publish_opts: { push: false, notify: false }, published_at: null, created_by: null };
    // A trainee's week goes only while they are in the academy (lib/plan-builder/timed-may.ts).
    Object.assign(db.tables.athletes.find((a) => a.id === A)!, { status: 'active', is_academy: true });
    db.tables.weekly_plan_versions = [v];
    await runScheduledPlanPublishes(db.client, new Date());
    expect(db.tables.weekly_plans).toMatchObject([{ athlete_id: A, status: 'pushed' }]);
    await runLater();
    expect(h.seen).toEqual([]);
  });

  it('one that hangs is left after its time', async () => {
    vi.useFakeTimers({ now: new Date('2026-09-30T10:00:00Z') });
    crowd(2);
    h.fake = (id) => (id === 'p0' ? new Promise(() => {}) : Promise.resolve());
    const job = matchPublishedWeeks(db.client, [{ week: W, athleteId: null }]);
    await vi.advanceTimersByTimeAsync(PUBLISH_MATCH_TOTAL_MS + 1);
    expect(await job).toEqual({ people: 2, matched: 1 });
  });

  it('the runs cannot be read: logged, never thrown', async () => {
    const bad = { from: () => { throw Object.assign(new Error('x'), { code: '08006' }); } };
    expect(await matchPublishedWeeks(bad as never, [{ week: W, athleteId: null }])).toEqual({ people: 0, matched: 0 });
    expect(warned).toEqual(['[match-at-publish] runs not read 08006']);
  });
});
