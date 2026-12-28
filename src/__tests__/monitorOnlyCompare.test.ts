// "Their plan is written outside the system": nothing of ours goes to that trainee's watch, and the runs still come in and are
// compared with the week written here. One week is published, sent (or held by the mark), run and synced twice, through the real
// doors: once with no mark and once marked. Every screen that compares a run with the plan must give the same answer in both.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import he from '../../messages/he.json';
import { createMemoryDb } from './helpers/memory-db';
import { FakeGarminClient, garmin, onAccount } from './helpers/watch-world';

type Row = Record<string, any>;
vi.setConfig({ testTimeout: 60_000 });
// The services' times carry no zone; the server, and so this file, reads them as UTC.
const h = vi.hoisted(() => (process.env.TZ = 'UTC', { db: null as any, runs: [] as any[], splits: {} as Record<string, any[]>, strava: [] as any[], me: null as any, later: [] as any[], said: [] as string[] }));
vi.mock('next/server', async (o) => ({ ...(await o<object>()), after: (f: unknown) => { h.later.push(f); } }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: class extends FakeGarminClient {
  async getActivities() { return h.runs.map((r) => ({ ...r })); }
  async getActivityFull() { return { summaryDTO: {} }; }
  async getActivityTrace() { return { gpsPoints: [], stream: null }; }
  async getActivitySplits(id: number) { return h.splits[id] ?? []; }
  async getActivityWorkout() { return null; }
} }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: async () => {}, persistRefreshedGarminTokensForAll: async () => {} }));
vi.mock('@/lib/garmin/stream-store', () => ({ saveActivityStream: async () => true, activitiesWithStreams: async () => new Set(), loadActivityStream: async () => null }));
vi.mock('@/lib/encryption', () => ({ decrypt: () => ({ access_token: 't', refresh_token: 'r', expires_at: 9e9 }), encrypt: () => 'x' }));
vi.mock('@/lib/strava/client', () => ({ StravaClient: class { async getAllActivities() { return h.strava.map((a) => ({ ...a })); } } }));
vi.mock('@/lib/strava/enrich', () => ({ enrichStravaActivity: async () => null, getValidStravaToken: async () => 'token', isMissingColumnError: () => false, needsStravaEnrich: () => false }));
vi.mock('@/lib/providers/profile', () => ({ fillMissingProfileFields: async () => [], stravaProfileFields: async () => ({}), garminProfileFields: async () => ({}) }));
vi.mock('@/lib/badges/award-engine', () => ({ checkAndAwardBadges: async () => ({ awarded: [] }) }));
vi.mock('@/lib/challenges/engine', () => ({ checkAndAwardChallenges: async () => ({ awarded: [] }) }));
vi.mock('@/lib/prs/new-record-alert', () => ({ notifyNewRecords: async () => {} }));
vi.mock('@/lib/shoes', () => ({ checkShoeAlert: async () => {} }));
vi.mock('@/lib/push', async (o) => ({ ...(await o<object>()), notifyTeammatesOfActivity: async () => 0, notifyAthlete: async (n: any) => { h.said.push(n.copy('he').body); return {}; }, notifyAthletes: async () => ({}) }));
vi.mock('@/lib/post-workout', async (o) => ({ ...(await o<object>()), notifyMainWorkoutFeedback: async () => {} }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async () => {} }));
vi.mock('@/lib/plans/cache', async (o) => ({ ...(await o<object>()), revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({
  ...(await o<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: h.me }), requireCallerForAthlete: async () => ({ denied: null, caller: h.me }),
}));
vi.mock('@/lib/auth-session', async (o) => ({ ...(await o<object>()), requireSession: async () => ({ ok: true, user: { isStaff: true, name: 'coach', athleteId: BOSS } }) }));

const { writeWeek } = await import('@/lib/academy/coach-tools-server');
const { publishVersion } = await import('@/lib/plan-builder/server');
const { forgetSwitch } = await import('@/lib/watch/monitor-only');
const { runStravaSyncRequest } = await import('@/app/api/strava/sync-activities/route');
const { runSyncRequest } = await import('@/app/api/garmin/sync-activities/route');
const { matchAthleteActivities } = await import('@/lib/plans/match-athlete-activities');
const { ensureMatchedWorkout } = await import('@/lib/plans/matched-workout');
const { loadFeedPlanVerdicts } = await import('@/lib/feed/plan-verdicts');
const { computeAcademyWeekAdherence, computeAthleteWeekHistory } = await import('@/lib/academy/report');
const { buildWeeklyReport, skipReason } = await import('@/lib/academy/weekly-report');
const { loadGradedWeeks } = await import('@/lib/coach/graded-weeks-server');
const { computeRoster } = await import('@/lib/coach/roster-server');
const { computeCoachAlerts } = await import('@/lib/coach/alerts');
const { GET: segments } = await import('@/app/api/academy/segments/route');
const { GET: weekBoard } = await import('@/app/api/academy/week-board/route');
const { GET: today } = await import('@/app/api/academy/today/route');
const { GET: weekVsPlan } = await import('@/app/api/academy/week-vs-plan/route');
const { GET: dayWorkout } = await import('@/app/api/academy/workout/route');
const { GET: me } = await import('@/app/api/academy/me/route');
const { GET: members } = await import('@/app/api/academy/members/route');
const { GET: planScores } = await import('@/app/api/me/plan-scores/route');
const { GET: dispatch } = await import('@/app/api/academy/dispatch/route');
const { POST: dayPlan } = await import('@/app/api/academy/day-plan/route');
const { dispatchMorningReminders } = await import('@/lib/academy/morning-reminder-server');
const { POST: savePlan, PUT: setPlan } = await import('@/app/api/plans/route');
const { POST: pushWorkouts } = await import('@/app/api/garmin/push-workouts/route');

const id = (n: number) => `aaaaaaaa-0000-4000-8000-00000000000${n}`;
const [T, BOSS] = [id(1), id(2)];
const WEEK = '2026-12-27', SUN = WEEK, TUE = '2026-12-29';
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, [...new Set(['id', 'created_at', ...Object.keys(d.columns)])]]));
const at = (iso: string) => vi.setSystemTime(new Date(iso));
const db = () => h.db.client as never;
const T_ = () => h.db.tables as Record<string, Row[]>;

const distance = (order: number, type: string, m: number, pace?: [number, number]) => ({ order, type, durationType: 'distance', durationValue: m, ...(pace ? { targetType: 'pace', targetPaceMinPerKm: pace[0], targetPaceMaxPerKm: pace[1] } : { targetType: 'no_target' }) });
const easy = (dayOfWeek: number, km: number) => ({ dayOfWeek, name: `Easy ${km}`, description: '', expectedDistanceM: km * 1000, steps: [distance(1, 'active', km * 1000, [320, 350])] });
const reps = (dayOfWeek: number) => ({
  dayOfWeek, name: '6 x 1000', description: '', expectedDistanceM: 11_000,
  steps: [distance(1, 'warmup', 2000), { order: 2, type: 'repeat', repeatCount: 6, repeatSteps: [distance(1, 'interval', 1000, [225, 235]), distance(2, 'recovery', 400)] }, distance(3, 'cooldown', 1000)],
});
const OWN = [easy(0, 8), reps(2), easy(4, 10)];
const CLUB = [easy(0, 9), easy(1, 5), easy(2, 16), easy(4, 6)];

const lap = (distance: number, pace: number) => ({ distance, duration: (distance / 1000) * pace, averageSpeed: 1000 / pace, averageHR: 150, maxHR: 170 });
const REPS_RUN = [lap(2000, 330), ...Array.from({ length: 6 }, (_, i) => [lap(1000, i === 5 ? 260 : 230), lap(400, 380)]).flat(), lap(1000, 340)];

function world() {
  Object.assign(garmin, { creates: 0, fail: null, gate: null }); garmin.account.clear();
  h.runs = []; h.strava = []; h.splits = {}; h.later = [];
  forgetSwitch();
  h.db = createMemoryDb({
    schema: SCHEMA, unique: { athlete_activities: [['athlete_id', 'garmin_activity_id']], activity_plan_matches: [['activity_id'], ['athlete_id', 'weekly_plan_id', 'workout_key']], plan_push_status: [['athlete_id', 'version_id']] },
    defaults: { athlete_activities: () => ({ source: 'garmin' }), workout_deliveries: () => ({ device_confirmed_at: null, garmin_workout_id: null, plan_id: null }) },
  });
  Object.assign(h.db.client, { storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) }, rpc: async () => ({ data: true, error: null }) });
  T_().groups.push({ id: 'g1', coach_id: COACH_ID, name: 'Group 1', created_at: '2026-01-01' });
  const base = { coach_id: COACH_ID, status: 'active', approved: true, extra_roles: [], created_at: '2026-01-01T00:00:00Z', availability: 'active' };
  T_().athletes.push(
    { ...base, id: T, name: 'trainee', role: 'runner', is_academy: true, group_id: 'g1', academy_coach_id: BOSS, garmin_auth: { t: 1 }, has_garmin: true, strava_auth: 'x', has_strava: true, data_source: 'garmin', academy_joined_on: '2026-06-01' },
    { ...base, id: BOSS, name: 'coach', role: 'admin', is_academy: false },
  );
}
const flag = (feature: string, scope_type: string, scope_id: string, set_at = '2026-12-20T08:00:00Z') => T_().feature_enablements.push({ feature, scope_type, scope_id, enabled: true, set_at });
const mark = () => { flag('plan_kept_outside', 'club', '*'); flag('plan_kept_outside_person', 'athlete', T); };
const club = () => T_().weekly_plans.push({ id: id(8), coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-25T00:00:00Z', parsed_workouts: { workouts: CLUB } });

const post = (body: object) => new Request('http://internal/x', { method: 'POST', body: JSON.stringify(body) }) as never;
const publish = () => writeWeek(db(), { athleteId: T, weekStart: WEEK, workouts: OWN, pushDays: [0, 2, 4], enteredBy: BOSS } as never);
/** Sunday's run comes from Strava alone, Tuesday's from Garmin with its laps. */
const run = async () => {
  h.strava = [{ id: 9001, name: 'Run', type: 'Run', start_date_local: `${SUN}T06:00:00Z`, distance: 8050, moving_time: 2680, elapsed_time: 2700, map: {} }];
  const m = REPS_RUN.reduce((a, l) => a + l.distance, 0), s = Math.round(REPS_RUN.reduce((a, l) => a + l.duration, 0));
  h.runs = [{ activityId: 555, activityName: 'Run', activityType: 'running', startTimeLocal: `${TUE}T06:00:00`, distance: m, duration: s, elapsedDuration: s, lapCount: REPS_RUN.length, workoutId: null, calories: null, averageHR: 150, maxHR: 170, elevationGain: 10 }];
  h.splits = { 555: REPS_RUN };
  const strava = await (await runStravaSyncRequest(post({ athleteId: T }))).json();
  const fromGarmin = await (await runSyncRequest(post({ athleteId: T }))).json();
  return [strava.synced, fromGarmin.synced];
};
/** The week from its publishing on Saturday evening to Wednesday evening. */
async function live(o: { marked: boolean; club?: boolean }) {
  world();
  at('2026-12-26T18:00:00Z');
  if (o.club) club();
  if (o.marked) mark();
  const sent = await publish();
  at('2026-12-30T16:00:00Z');
  return { sent, synced: await run() };
}

const staff = () => { h.me = { athleteId: BOSS, role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: true }; };
const self = () => { h.me = { athleteId: T, role: 'runner', roles: ['runner'], isStaff: false, isSuperUser: false }; };
const get = async (route: (r: Request) => Promise<Response>, query: string) => {
  const r = await route(new Request(`http://x/api?${query}`, { headers: { authorization: 'Bearer x' } }));
  const body = await r.json();
  expect(r.status, JSON.stringify(body)).toBe(200);
  return body;
};
const runOf = (day: string) => T_().athlete_activities.find((a) => String(a.start_time).startsWith(day))!;
const ring = async (viewer: { athleteId: string | null; isStaff: boolean }) => {
  const rows = [SUN, TUE].map(runOf);
  const v = await loadFeedPlanVerdicts(db(), rows as never, viewer);
  return rows.map((r) => v.get(r.id) ?? null);
};
/** What says whether the workout is on the watch: the one thing that is to be different. */
const WATCH_KEYS = new Set(['onWatch', 'watch', 'deliveries', 'device_confirmed_at', 'monitorOnly']);
const plain = (v: unknown) => {
  const seen = new Map<string, string>();
  return JSON.parse(JSON.stringify(v ?? null, (k, x) => (WATCH_KEYS.has(k) ? undefined : x instanceof Map ? [...x] : x))
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-4000-8000-[0-9a-f]{12}/g, (u) => (seen.has(u) ? seen : seen.set(u, `#${seen.size}`)).get(u)!));
};

const SURFACES: Array<[string, () => Promise<unknown>, (out: any) => void]> = [
  ['the stored match of each run', async () => T_().activity_plan_matches.map((m) => ({ day: String(T_().athlete_activities.find((a) => a.id === m.activity_id)?.start_time).slice(0, 10), key: m.workout_key, own: T_().weekly_plans.find((p) => p.id === m.weekly_plan_id)?.athlete_id === T })).sort((a, b) => a.day.localeCompare(b.day)),
    (o) => expect(o).toEqual([{ day: SUN, key: 'day-0-part-1-single', own: true }, { day: TUE, key: 'day-2-part-1-single', own: true }])],
  ['the planned workout of a run (its page and its question)', async () => Promise.all([SUN, TUE].map(async (d) => (await ensureMatchedWorkout(db(), runOf(d).id, T))?.workout.name)), (o) => expect(o).toEqual(['Easy 8', '6 x 1000'])],
  ['the feed ring, to the trainee', () => ring({ athleteId: T, isStaff: false }), (o) => { expect(o[0].score).toBeGreaterThan(0.9); expect(o[1]).toMatchObject({ reps: { inBand: 5, total: 6 } }); expect(o[1].score).toBeGreaterThan(0); }],
  ['the feed ring, to staff', () => ring({ athleteId: BOSS, isStaff: true }), (o) => { expect(o[0].score).toBeGreaterThan(0.9); expect(o[1].reps.total).toBe(6); }],
  ['the run page: score, blocks and each rep', async () => { self(); return get(segments, `athleteId=${T}&date=${TUE}&activityId=${runOf(TUE).id}&verdict=1&bands=1`); },
    (o) => { expect(o.verdict.score).toBeGreaterThan(0); expect(o.bands.length).toBeGreaterThan(0); }],
  ['the academy\'s week: done and planned', async () => (await computeAcademyWeekAdherence({ weekStart: WEEK, onlyAthleteIds: [T], withExecution: true })).athletes[0],
    (o) => { expect(o.week).toMatchObject({ plannedCount: 3, completedCount: 2 }); expect(o.noPlan).toBeUndefined(); expect(o.week.workouts[1].execution.score).toBeGreaterThan(0); expect(o.week.gradedCount).toBe(2); }],
  ['the trainee\'s weeks one after the other', () => computeAthleteWeekHistory({ athleteId: T, weeks: 2 } as never), (o) => expect(JSON.stringify(o)).toContain('"completedCount":2')],
  ['the week list on the trainee\'s page (coach)', async () => { staff(); return get(weekBoard, `athleteId=${T}&weekStart=${WEEK}`); }, (o) => { expect(o.totals).toMatchObject({ plannedCount: 3, doneCount: 2, plannedKm: 29 }); expect(o.workouts.map((w: Row) => w.compliance.color)).toEqual(['green', 'green', 'grey']); expect(o.unplanned).toEqual([]); }],
  ['the week list, to the trainee', async () => { self(); return get(weekBoard, `athleteId=${T}&weekStart=${WEEK}`); }, (o) => expect(o.totals).toMatchObject({ plannedCount: 3, doneCount: 2 })],
  ['plan against done, every engine', async () => { staff(); return get(weekVsPlan, `athleteId=${T}&weekStart=${WEEK}`); }, (o) => { expect(o).toMatchObject({ plannedCount: 3, completedCount: 2 }); expect(JSON.stringify(o)).toContain('"answered":true'); }],
  ['one workout, plan against done', async () => { staff(); return get(dayWorkout, `athleteId=${T}&date=${TUE}`); }, (o) => { expect(JSON.stringify(o)).toContain('6 x 1000'); }],
  ['the trainee\'s academy home', async () => { self(); return get(me, `athleteId=${T}&weekStart=${WEEK}`); }, (o) => { expect(o.isMember).toBe(true); expect(o.week).toMatchObject({ plannedCount: 3, completedCount: 2 }); expect(o.week.workouts[1].status).toMatchObject({ kind: 'done', score: expect.any(Number) }); }],
  ['the trainee\'s scores of the week', async () => { self(); return get(planScores, `weekStart=${WEEK}`); }, (o) => expect(JSON.stringify(o)).toMatch(/"score":(0\.\d|1)/)],
  ['the list of trainees', async () => { staff(); return (await get(members as never, `weekStart=${WEEK}`)).members.find((m: Row) => m.athleteId === T); }, (o) => { expect(o).toMatchObject({ plannedCount: 3, completedCount: 2, hasPersonalPlan: true }); expect(o.planOutside).toBeUndefined(); }],
  ['the coach\'s weekly report', async () => { const r = await buildWeeklyReport(WEEK, { onlyAthleteIds: [T] }); return { ...r, skip: skipReason(r) }; }, (o) => { expect(o.skip).toBeNull(); expect(JSON.stringify(o)).toContain('trainee'); }],
  ['the coach\'s graded weeks', async () => (await loadGradedWeeks(db(), { weeks: [WEEK], runsTo: '2026-12-30', scope: new Set([T]) })), (o) => { expect(o[0].weeks[0].adh).toMatchObject({ plannedCount: 3, completedCount: 2 }); }],
  ['the club\'s roster', async () => (await computeRoster(db(), { now: new Date(), week: WEEK })).runners.find((r) => r.id === T), (o) => expect(o).toBeTruthy()],
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  for (const k of ['error', 'warn', 'log'] as const) vi.spyOn(console, k).mockImplementation(() => {});
  staff();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const sentRows = () => T_().workout_deliveries.filter((d) => d.athlete_id === T);

describe.each([['no club week beside it', false], ['in a pack, with the club\'s week beside it', true]])('a week written here, %s', (_n, withClub) => {
  it('control: with no mark it is on the watch; marked, it is published and nothing is sent; the runs come in from both services', async () => {
    const a = await live({ marked: false, club: withClub });
    expect([a.sent.status, a.synced, sentRows().length > 0, garmin.creates > 0]).toEqual(['sent', [1, 1], true, true]);
    const b = await live({ marked: true, club: withClub });
    expect(b).toMatchObject({ sent: { status: 'saved', monitorOnly: true }, synced: [1, 1] });
    expect([sentRows(), onAccount(), garmin.creates]).toEqual([[], [], 0]);
    expect(T_().weekly_plans.find((p) => p.athlete_id === T)).toMatchObject({ status: 'pushed' });
    expect(T_().athlete_activities.map((r) => [r.source, String(r.start_time).slice(0, 10)]).sort()).toEqual([['garmin', TUE], ['strava', SUN]]);
  });

  it.each(SURFACES)('%s: as with no mark', async (_s, read, check) => {
    await live({ marked: false, club: withClub });
    const sent = await read(); staff();
    await live({ marked: true, club: withClub });
    const held = await read();
    check(held);
    expect(plain(held)).toEqual(plain(sent));
    expect(garmin.creates).toBe(0);
  });
});

describe('the doors that leave a week published for a marked trainee', () => {
  const status = () => T_().weekly_plans.find((p) => p.athlete_id === T)?.status;
  const compared = async () => (await computeAcademyWeekAdherence({ weekStart: WEEK, onlyAthleteIds: [T] })).athletes[0].week.completedCount;
  const settle = async (door: () => Promise<unknown>) => {
    world(); at('2026-12-26T18:00:00Z'); mark();
    await door();
    at('2026-12-30T16:00:00Z');
    await run();
    expect([status(), T_().activity_plan_matches.length, await compared(), (await ring({ athleteId: T, isStaff: false })).filter(Boolean).length, garmin.creates]).toEqual([expect.stringMatching(/^(pushed|partial)$/), 2, 2, 2, 0]);
  };
  it('the plan builder', () => settle(async () => {
    const draft = { id: id(7), week_start: WEEK, athlete_id: T, version: 1, state: 'draft', body: { workouts: OWN }, created_at: '2026-12-26T00:00:00Z', source: { rev: 'r1' } };
    T_().weekly_plan_versions.push(draft);
    await publishVersion(db(), { ...draft } as never, { push: true, notify: false } as never, BOSS);
  }));
  it('the academy\'s composer: saved, sent (refused by the mark), and its status', () => settle(async () => {
    const saved = await (await savePlan(post({ coach_id: COACH_ID, week_start_date: WEEK, original_input: '[built in-app]', status: 'draft', trainees: [{ athlete_id: T, parsed_workouts: { workouts: OWN } }] }))).json();
    const planId = saved.plans[0].plan.id;
    const r = await pushWorkouts(post({ planId, workouts: OWN, athleteIds: [T], weekStartDate: WEEK }));
    expect([r.status, (await r.json()).monitorOnly]).toEqual([409, true]);
    await setPlan(post({ plan_id: planId, status: 'partial' }));
  }));
});

describe('two more doors to the watch', () => {
  const both = async (door: () => Promise<unknown>) => {
    const made: number[] = [];
    for (const marked of [false, true]) { world(); at('2026-12-26T18:00:00Z'); if (marked) mark(); await door(); made.push(garmin.creates); }
    return made;
  };
  it('one day written from the academy\'s book: it goes with no mark; marked, it is published and compared, and nothing goes', async () => {
    const made = await both(async () => {
      T_().academy_tests.push({ id: id(5), athlete_id: T, test_date: '2026-11-01', protocol: '30min', duration_sec: 1800, distance_m: 7143, excluded_reason: null, status: 'approved', created_at: '2026-11-01T00:00:00Z' });
      const r = await dayPlan(post({ date: SUN, recipients: [T], workout: { name: 'Easy 8', steps: [distance(1, 'active', 8000)] } }));
      expect(r.status).toBe(200);
      expect(T_().weekly_plans.map((p) => [p.athlete_id, p.status])).toEqual([[T, 'pushed']]);
    });
    expect(made).toEqual([1, 0]);
    at('2026-12-30T16:00:00Z');
    await run();
    expect((await ring({ athleteId: T, isStaff: false }))[0]?.score).toBeGreaterThan(0.9);
    expect(sentRows()).toEqual([]);
  });
  it('the morning reminder: still told of the workout in the app, and nothing goes to the watch', async () => {
    await live({ marked: true });
    T_().athletes[0].notification_prefs = { morningReminder: { enabled: true, time: '06:00' } };
    T_().push_subscriptions.push({ id: id(6), athlete_id: T, endpoint: 'https://push.example/x', keys: {} });
    at('2026-12-31T04:02:00Z');
    const out = await dispatchMorningReminders(db());
    expect(out.due).toBe(1);
    expect([garmin.creates, sentRows()]).toEqual([0, []]);
    expect(out.skipped).toEqual({});
  });
});

describe('a run that was tied to the club\'s week before their own was written', () => {
  /** Sunday's run is in, and tied to the club's; then the coach writes the trainee's own week, and Wednesday it syncs again. */
  const late = async (marked: boolean) => {
    world(); club(); if (marked) mark();
    at('2026-12-28T10:00:00Z');
    h.strava = []; await run();
    T_().athlete_activities.splice(0, 9, ...T_().athlete_activities.filter((a) => String(a.start_time).startsWith(SUN)));
    T_().activity_plan_matches.length = 0;
    await matchAthleteActivities(db(), T);
    expect(T_().activity_plan_matches.map((m) => m.weekly_plan_id)).toEqual([id(8)]);
    await publish();
    at('2026-12-30T16:00:00Z');
    await run();
    return T_().activity_plan_matches.map((m) => m.weekly_plan_id === id(8)).sort();
  };
  it('marked: it moves to their own week at the next sync, though the club\'s switch for it is off', async () => {
    expect(await late(true)).toEqual([false, false]);
    expect(await ring({ athleteId: T, isStaff: false })).toEqual([expect.objectContaining({ plannedKm: 8 }), expect.objectContaining({ plannedKm: expect.any(Number) })]);
  });
  it('no mark: as before, it stays with the club\'s', async () => { expect(await late(false)).toEqual([false, true]); });
});

describe('"not on the watch" is not said of them', () => {
  const NOT_YET = he.trainee.reminder.notOnWatch;
  /** The trainee's own week and home on Wednesday, and Thursday's reminder. */
  const heard = async (marked: boolean) => {
    await live({ marked });
    // With no mark: the send of Thursday's was lost, so that the words of before are there to be seen.
    T_().workout_deliveries.length = 0;
    self();
    const week = await get(weekBoard as never, `athleteId=${T}&weekStart=${WEEK}`);
    const home = await get(today as never, `athleteId=${T}`);
    T_().athletes[0].notification_prefs = { morningReminder: { enabled: true, time: '06:00' } };
    T_().push_subscriptions.push({ id: id(6), athlete_id: T, endpoint: 'https://push.example/x', keys: {} });
    at('2026-12-31T04:02:00Z');
    h.said = [];
    await dispatchMorningReminders(db());
    return { week, home, said: [...h.said] };
  };
  it('the week and the home carry `monitorOnly`, and the reminder says the workout and nothing of the watch', async () => {
    const marked = await heard(true);
    expect([marked.week.monitorOnly, marked.home.monitorOnly]).toEqual([true, true]);
    const plain = await heard(false);
    expect(['monitorOnly' in plain.week, 'monitorOnly' in plain.home]).toEqual([false, false]);
    expect([marked.said.length, plain.said.length]).toEqual([1, 1]);
    expect(plain.said[0]).toContain(NOT_YET);
    expect(marked.said[0]).toContain('10');
    expect(plain.said[0].replace(` · ${NOT_YET}`, '')).toBe(marked.said[0]);
  });
  const alerts = async () => (await computeCoachAlerts(db(), { scope: null, healthIds: null, health: 'none', noRunDays: 3, now: new Date() } as never)).runners.find((r) => r.id === T)?.alerts.map((a) => a.kind) ?? [];
  it('the coach\'s alerts: none for a marked trainee, and as before with no mark', async () => {
    await live({ marked: true });
    expect(await alerts()).toEqual([]);
    T_().feature_enablements.length = 0;
    forgetSwitch();
    expect(await alerts()).toEqual(['notOnWatch']);
  });
  it('the week\'s sending: a list of its own, with the plan counted and no day unsent', async () => {
    await live({ marked: true });
    const { roster } = await get(dispatch as never, `weekStart=${WEEK}`);
    expect(roster.find((r: Row) => r.athleteId === T)).toMatchObject({ planWorkouts: 3, unsentDays: [], monitorOnly: true });
  });
});
