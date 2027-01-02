import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { israelToday, addDaysToDateStr, planWeekStartOf } from '@/lib/utils';

/**
 * The owner's rule (Ofer, 2026-12-01): ONLY runners in pace group 1, 2 or 3 receive the
 * club week. Academy-only trainees and members with no group used to be defaulted into
 * `group2` and got the whole club week on their Garmin.
 *
 * - the shared resolver (lib/plans/pace-group clubPaceGroupOf) has no default — while the
 *   club has exactly 3 groups with readable goals; otherwise it answers the old mapping and
 *   nobody is dropped, and the cleanup refuses ('not-applied', 'pace groups unclear');
 * - POST /api/garmin/push-workouts drops them from a CLUB week and answers
 *   `skipped: 'not-in-pace-group'`, while a trainee's personal week is untouched. It never
 *   deletes: it returns a dry run for the athletes IT left out;
 * - lib/plans/club-week-cleanup lists strictly-future, never-run club workouts (dry run
 *   writes nothing); only POST /api/admin/club-week/cleanup { dryRun: false } deletes, admin-only;
 * - the planner's picker never selects them.
 */

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn() }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: true }) }));
// The trainees here chose to hear it; the rule itself is in paceAlertsPerson.test.ts.
vi.mock('@/lib/academy/pace-alerts', () => ({ paceAlertsFor: async (a: { is_academy?: boolean | null }) => !!a.is_academy }));
vi.mock('@/lib/watch', () => ({ appleCandidates: async () => new Set(), deliverWeek: vi.fn(), resolveWatchProvider: () => 'garmin' }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (p: Promise<unknown>) => { h.after.push(p); } }));

const h = vi.hoisted(() => ({
  pushed: [] as Array<{ id: string; pace: number | undefined; paceTarget: boolean }>,
  deleted: [] as string[],
  goneIds: new Set<string>(),
  after: [] as Promise<unknown>[],
  user: null as Record<string, unknown> | null,
}));
vi.mock('@/lib/garmin/push-week', () => ({
  pushWeekToAthlete: async (a: { athlete: { id: string; name: string }; paceTarget: boolean; plannedWorkouts: Array<{ steps: Array<{ targetPaceMinPerKm?: number }> }> }) => {
    h.pushed.push({ id: a.athlete.id, pace: a.plannedWorkouts[0]?.steps[0]?.targetPaceMinPerKm, paceTarget: a.paceTarget });
    return { athleteId: a.athlete.id, athleteName: a.athlete.name, status: 'success' };
  },
}));
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class {
    async deleteWorkout(id: string) {
      if (h.goneIds.has(id)) throw Object.assign(new Error('Request failed with status code 404'), { response: { status: 404 } });
      h.deleted.push(id);
    }
  },
}));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<object>()),
  requireSession: async () => (h.user ? { ok: true, user: h.user } : { ok: false, status: 401, error: 'no session' }),
}));

const { clubPaceGoals, clubPaceGroupOf, clubPaceGroupsClear, paceGroupKeyFor, NOT_IN_PACE_GROUP, PACE_GROUPS_UNCLEAR } = await import('@/lib/plans/pace-group');
const { recipientIds, EVERYONE } = await import('@/components/day-session/WatchSend');
const pushRoute = await import('@/app/api/garmin/push-workouts/route');
const cleanupRoute = await import('@/app/api/admin/club-week/cleanup/route');
const { cleanClubWeekStrays, CLEANUP_AUDIT_KEY } = await import('@/lib/plans/club-week-cleanup');
const { watchBatches } = await import('@/lib/week-setup/watch-batches');

const GROUPS = [
  { id: 'g-mid', marathonGoal: 'SUB 2:35' },
  { id: 'g-fast', marathonGoal: 'SUB 2:30' },
  { id: 'g-slow', marathonGoal: 'SUB 2:45' },
];

describe('clubPaceGroupOf — the club week has no default pack', () => {
  it('maps the three pace groups fastest first', () => {
    expect(clubPaceGroupOf(GROUPS, 'g-fast')).toBe('group1');
    expect(clubPaceGroupOf(GROUPS, 'g-mid')).toBe('group2');
    expect(clubPaceGroupOf(GROUPS, 'g-slow')).toBe('group3');
  });

  it('answers null for no group and an unknown group', () => {
    expect(clubPaceGroupOf(GROUPS, null)).toBeNull();
    expect(clubPaceGroupOf(GROUPS, undefined)).toBeNull();
    expect(clubPaceGroupOf(GROUPS, 'g-nobody-loaded')).toBeNull();
  });

  const TWO = GROUPS.slice(0, 2);
  const FOUR = [...GROUPS, { id: 'g-fourth', marathonGoal: 'SUB 3:00' }];
  const FIVE = [...FOUR, { id: 'g-fifth', marathonGoal: 'SUB 3:15' }];
  const UNPARSABLE = [GROUPS[0], GROUPS[1], { id: 'g-slow', marathonGoal: 'TBD' }];
  it.each([['2 groups', TWO], ['5 groups', FIVE], ['a fourth with no goal', [...GROUPS, { id: 'g-fourth', marathonGoal: '' }]], ['an unparsable goal', UNPARSABLE]])(
    'with %s the order is unclear: the old mapping, group2 default included — nobody dropped',
    (_label, groups) => {
      expect(clubPaceGroupsClear(groups)).toBe(false);
      for (const id of [null, 'g-nobody-loaded', ...groups.map((g) => g.id)]) {
        expect(clubPaceGroupOf(groups, id)).toBe(paceGroupKeyFor(groups, id));
      }
      expect(clubPaceGroupOf(groups, null)).toBe('group2');
    },
  );
  it('the fourth pack, the slowest, gets pack 3\'s list, and nobody else\'s place changes', () => {
    const withDemo = [...FOUR, { id: 'g-demo', marathonGoal: null, testOnly: true }];
    for (const groups of [FOUR, withDemo]) {
      expect(clubPaceGroupsClear(groups)).toBe(true);
      expect(['g-fast', 'g-mid', 'g-slow', 'g-fourth', null, 'g-nobody-loaded'].map((id) => clubPaceGroupOf(groups, id))).toEqual(['group1', 'group2', 'group3', 'group3', null, null]);
      expect(clubPaceGoals(groups)).toEqual([150, 155, 165]);
    }
  });
  it('the App Review demo group is not a fourth pack: the rule stays on, and nobody is sent by it', () => {
    const withDemo = [...GROUPS, { id: 'g-demo', marathonGoal: null, testOnly: true }];
    expect(clubPaceGroupsClear(withDemo)).toBe(true);
    expect(['g-fast', 'g-mid', 'g-slow', 'g-demo', null].map((id) => clubPaceGroupOf(withDemo, id))).toEqual(['group1', 'group2', 'group3', null, null]);
    expect(clubPaceGroupsClear([...TWO, { id: 'g-demo', marathonGoal: 'SUB 3:00', testOnly: true }])).toBe(false);
  });
  it('two equal goals are unclear too', () => {
    expect(clubPaceGroupsClear([GROUPS[0], GROUPS[1], { id: 'g-slow', marathonGoal: 'SUB 2:30' }])).toBe(false);
    expect(clubPaceGroupsClear(GROUPS)).toBe(true);
  });

  it('leaves the lane readers their group2 default (they draw, they never send)', () => {
    expect(paceGroupKeyFor(GROUPS, null)).toBe('group2');
  });
});

describe('the planner picker', () => {
  it('never selects a runner outside pace groups 1–3, in any mode', () => {
    const roster = [
      { id: 'a', name: 'A', pack: 0 as const, hasWatch: true },
      { id: 'x', name: 'X', pack: 1 as const, hasWatch: true, outOfPack: true },
    ];
    expect(recipientIds(roster, EVERYONE)).toEqual(['a']);
    expect(recipientIds(roster, { mode: 'pack', packs: [0, 1, 2], picked: [] })).toEqual(['a']);
    expect(recipientIds(roster, { mode: 'one', packs: [], picked: ['a', 'x'] })).toEqual(['a']);
  });
});

// ── the send route and the cleanup, on one fake club ───────────────────────────────────────

const P1 = uid(); const P2 = uid(); const P3 = uid();
const ACAD = uid(); // academy-only: is_academy, no group
const NOGROUP = uid(); // a member nobody placed
const ELSEWHERE = uid(); // in a group that is not one of the three (deleted, another coach's)
const COACH = uid(); const ADMIN = uid(); const RUNNER = uid();

const run = (pace: number) => ({ dayOfWeek: 0, name: 'ראשון', steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 2400, targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace }] });
const PLAN = { group1: { workouts: [run(255)] }, group2: { workouts: [run(265)] }, group3: { workouts: [run(275)] } };

const user = (athleteId: string, role: string, extra: Record<string, unknown> = {}) => ({
  athleteId, role, roles: [role], isStaff: ['admin', 'coach', 'academy_coach'].includes(role), isSuperUser: false,
  canApprove: false, isCoreRunner: false, email: `${role}@x`, name: role, ...extra,
});

let CLUB_PLAN: string;
let PERSONAL_PLAN: string;
const WEEK = planWeekStartOf(israelToday());
const today = WEEK; // the clock below

// The first day of the week, whichever day this runs: a club week is sent from today on.
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${WEEK}T10:00:00Z`) }); });
afterEach(() => { vi.useRealTimers(); });
beforeEach(() => {
  h.pushed = []; h.deleted = []; h.goneIds = new Set(); h.after = [];
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'coach_id', 'name', 'email', 'garmin_auth', 'is_academy', 'status', 'group_id', 'academy_coach_id', 'role', 'has_garmin', 'approved', 'extra_roles', 'is_super_user', 'is_test_account'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
      groups: ['id', 'coach_id', 'pace_profile', 'created_at'],
      workout_deliveries: ['id', 'plan_id', 'athlete_id', 'workout_date', 'workout_key', 'garmin_workout_id', 'status', 'device_confirmed_at', 'error_message'],
      activity_plan_matches: ['id', 'activity_id', 'athlete_id', 'weekly_plan_id', 'workout_key'],
      athlete_activities: ['id', 'athlete_id', 'garmin_workout_id'],
      app_settings: ['key', 'value', 'updated_at'],
    },
  });
  db.tables.groups.push(
    { id: 'g-mid', coach_id: COACH_ID, pace_profile: { marathonGoal: 'SUB 2:35' }, created_at: '2026-01-02' },
    { id: 'g-fast', coach_id: COACH_ID, pace_profile: { marathonGoal: 'SUB 2:30' }, created_at: '2026-01-01' },
    { id: 'g-slow', coach_id: COACH_ID, pace_profile: { marathonGoal: 'SUB 2:45' }, created_at: '2026-01-03' },
  );
  const a = (id: string, name: string, o: Record<string, unknown> = {}) => ({
    id, name, coach_id: COACH_ID, email: null, garmin_auth: { t: name }, has_garmin: true, is_academy: false,
    status: 'active', group_id: null, academy_coach_id: null, role: 'runner', ...o,
  });
  db.tables.athletes.push(
    a(P1, 'p1', { group_id: 'g-fast' }), a(P2, 'p2', { group_id: 'g-mid', is_academy: true }), a(P3, 'p3', { group_id: 'g-slow' }),
    a(ACAD, 'acad', { is_academy: true, academy_coach_id: COACH }), a(NOGROUP, 'nogroup'), a(ELSEWHERE, 'elsewhere', { group_id: 'g-deleted' }),
    a(COACH, 'coach', { role: 'coach' }), a(ADMIN, 'admin', { role: 'admin' }), a(RUNNER, 'runner', { group_id: 'g-fast' }),
  );
  db.tables.academy_trainee_coaches.push({ athlete_id: ACAD, coach_id: COACH, since: '2026-10-01' });
  CLUB_PLAN = uid(); PERSONAL_PLAN = uid();
  db.tables.weekly_plans.push(
    { id: CLUB_PLAN, coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, parsed_workouts: PLAN, status: 'pushed', created_at: '2026-11-01' },
    { id: PERSONAL_PLAN, coach_id: COACH_ID, athlete_id: ACAD, week_start_date: WEEK, parsed_workouts: { workouts: [run(300)] }, status: 'pushed', created_at: '2026-11-01' },
  );
});

const push = (body: Record<string, unknown>) => pushRoute.POST(new Request('http://x/api/garmin/push-workouts', {
  method: 'POST', body: JSON.stringify({ weekStartDate: WEEK, ...body }),
}) as never);

describe('POST /api/garmin/push-workouts — a club week', () => {
  it('reaches pace groups 1/2/3 unchanged and nobody else; the rest come back skipped', async () => {
    h.user = user(COACH, 'coach');
    const res = await push({
      planId: CLUB_PLAN, wholeWeek: true,
      batches: [
        { workouts: PLAN.group1.workouts, athleteIds: [P1] },
        { workouts: PLAN.group2.workouts, athleteIds: [P2, ACAD, NOGROUP, ELSEWHERE] },
        { workouts: PLAN.group3.workouts, athleteIds: [P3] },
      ],
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(h.pushed.map((p) => p.id).sort()).toEqual([P1, P2, P3].sort());
    // Each still on their own pack's paces, and never with alarms on the club week.
    expect(Object.fromEntries(h.pushed.map((p) => [p.id, p.pace]))).toEqual({ [P1]: 255, [P2]: 265, [P3]: 275 });
    expect(h.pushed.every((p) => !p.paceTarget)).toBe(true);
    const skipped = (body.results as Array<{ athleteId: string; skipped?: string; status: string }>).filter((r) => r.skipped);
    expect(skipped.map((r) => r.athleteId).sort()).toEqual([ACAD, NOGROUP, ELSEWHERE].sort());
    expect(skipped.every((r) => r.skipped === NOT_IN_PACE_GROUP && r.status === 'skipped')).toBe(true);
  });

  it('drops them on the history re-push (byAthleteGroup) too', async () => {
    h.user = user(COACH, 'coach');
    await push({ planId: CLUB_PLAN, workouts: PLAN.group1.workouts, athleteIds: [P3, ACAD, NOGROUP], byAthleteGroup: true });
    expect(h.pushed).toEqual([{ id: P3, pace: 275, paceTarget: false }]);
  });

  it("still delivers an academy-only trainee's PERSONAL week, alarms and all", async () => {
    h.user = user(COACH, 'coach');
    const res = await push({ planId: PERSONAL_PLAN, workouts: [run(300)], athleteIds: [ACAD] });
    expect(res.status).toBe(200);
    expect(h.pushed).toEqual([{ id: ACAD, pace: 300, paceTarget: true }]);
    expect((await res.json()).results.some((r: { skipped?: string }) => r.skipped)).toBe(false);
  });
});

describe('POST /api/garmin/push-workouts — somebody still waiting for approval', () => {
  const wait = (id: string, o: Record<string, unknown> = {}) => Object.assign(db.tables.athletes.find((a) => a.id === id)!, { approved: false, ...o });
  it('gets nothing even when a request names them; everyone else still does', async () => {
    h.user = user(COACH, 'coach');
    wait(P2);
    const res = await push({ planId: CLUB_PLAN, workouts: PLAN.group1.workouts, athleteIds: [P1, P2], byAthleteGroup: true });
    expect(res.status).toBe(200);
    expect(h.pushed.map((p) => p.id)).toEqual([P1]);
    expect((await res.json()).results).toContainEqual(expect.objectContaining({ athleteId: P2, status: 'skipped', skipped: 'not-approved' }));
  });
  it('nor with no plan named, nor their own week', async () => {
    h.user = user(COACH, 'coach');
    wait(P2); wait(ACAD);
    await push({ workouts: PLAN.group1.workouts, athleteIds: [P2] });
    await push({ planId: PERSONAL_PLAN, workouts: [run(300)], athleteIds: [ACAD] });
    expect(h.pushed).toEqual([]);
  });
  it('a coach whose own row was never marked approved still gets it', async () => {
    h.user = user(ADMIN, 'admin');
    wait(COACH, { group_id: 'g-fast' });
    await push({ planId: CLUB_PLAN, workouts: PLAN.group1.workouts, athleteIds: [COACH], byAthleteGroup: true });
    expect(h.pushed.map((p) => p.id)).toEqual([COACH]);
  });
});

// The club's groups made unclear three ways: the push must send exactly as before.
const makeUnclear = {
  '2 groups': () => { db.tables.groups.splice(db.tables.groups.findIndex((g) => g.id === 'g-slow'), 1); },
  '5 groups': () => { for (const [id, goal] of [['g-fourth', 'SUB 3:00'], ['g-fifth', 'SUB 3:15']]) db.tables.groups.push({ id, coach_id: COACH_ID, pace_profile: { marathonGoal: goal }, created_at: '2026-02-01' }); },
  'an unparsable goal': () => { (db.tables.groups.find((g) => g.id === 'g-slow') as { pace_profile: unknown }).pace_profile = { marathonGoal: 'TBD' }; },
};

describe('POST /api/garmin/push-workouts — pace groups unclear', () => {
  it.each(Object.keys(makeUnclear))('with %s nobody is dropped (old behaviour)', async (label) => {
    makeUnclear[label as keyof typeof makeUnclear]();
    h.user = user(COACH, 'coach');
    const res = await push({ planId: CLUB_PLAN, workouts: PLAN.group1.workouts, athleteIds: [P1, ACAD, NOGROUP, ELSEWHERE], byAthleteGroup: true });
    const body = await res.json();
    expect(h.pushed.map((p) => p.id).sort()).toEqual([P1, ACAD, NOGROUP, ELSEWHERE].sort());
    // The old fallback: no group / an unknown group → the middle pack.
    expect(Object.fromEntries(h.pushed.map((p) => [p.id, p.pace]))).toMatchObject({ [ACAD]: 265, [NOGROUP]: 265, [ELSEWHERE]: 265 });
    expect(body.results.some((r: { skipped?: string }) => r.skipped)).toBe(false);
    expect(body.cleanup).toBeUndefined();
  });
});

describe('the Saturday screen batches (watch-batches)', () => {
  it('leave out everyone outside pace groups 1–3', async () => {
    const out = await watchBatches(db.client as never, WEEK);
    expect(out?.batches.flatMap((b) => b.athleteIds).sort()).toEqual([P1, P2, P3, RUNNER].sort());
  });
});

// Production, 22.12: the App Review demo group is a 4th row in `groups`, with no goal.
describe('with the App Review demo group in the club', () => {
  const REVIEWER = uid();
  beforeEach(() => {
    db.tables.groups.push({ id: 'g-demo', coach_id: COACH_ID, pace_profile: null, created_at: '2026-02-01' });
    db.tables.athletes.push({ id: REVIEWER, name: 'reviewer', coach_id: COACH_ID, email: null, garmin_auth: { t: 'r' }, has_garmin: true, is_academy: false, status: 'active', group_id: 'g-demo', academy_coach_id: null, role: 'runner', is_test_account: true });
    h.user = user(COACH, 'coach');
  });
  const everyone = [P1, P2, P3, ACAD, NOGROUP, ELSEWHERE, REVIEWER];

  it('the send reaches packs 1–3 on their own paces and skips the rest', async () => {
    await push({ planId: CLUB_PLAN, workouts: PLAN.group1.workouts, athleteIds: everyone, byAthleteGroup: true });
    expect(Object.fromEntries(h.pushed.map((x) => [x.id, x.pace]))).toEqual({ [P1]: 255, [P2]: 265, [P3]: 275 });
  });
  // With a goal the demo group took a lane, and every slower pack got the paces of the pack above it.
  it.each([['faster than all', 'SUB 2:00'], ['between two packs', 'SUB 2:32']])('with a goal on it (%s) every pack still gets its own paces', async (_n, goal) => {
    db.tables.groups.find((x) => x.id === 'g-demo')!.pace_profile = { marathonGoal: goal };
    await push({ planId: CLUB_PLAN, workouts: PLAN.group1.workouts, athleteIds: everyone, byAthleteGroup: true });
    expect(Object.fromEntries(h.pushed.map((x) => [x.id, x.pace]))).toEqual({ [P1]: 255, [P2]: 265, [P3]: 275 });
  });
  it('not known which group it is: nothing is sent, batched or judged, instead of counting it as a pack', async () => {
    db.tables.groups.find((x) => x.id === 'g-demo')!.pace_profile = { marathonGoal: 'SUB 2:00' };
    seedWatches();
    const from = db.client.from.bind(db.client);
    vi.spyOn(db.client, 'from').mockImplementation(((t: string) => {
      const q = from(t);
      return t !== 'athletes' ? q : new Proxy(q, { get: (o, k) => k === 'select' ? (c: string) => (c === 'id, is_test_account' ? from('not_readable') : o).select(c) : Reflect.get(o, k) });
    }) as never);
    const res = await push({ planId: CLUB_PLAN, workouts: PLAN.group1.workouts, athleteIds: everyone, byAthleteGroup: true });
    expect(res.status).toBe(500);
    expect(h.pushed).toEqual([]);
    await expect(watchBatches(db.client as never, WEEK)).rejects.toBeTruthy();
    await expect(cleanClubWeekStrays(db.client as never, { dryRun: false, gapMs: 0, source: 'admin' })).rejects.toBeTruthy();
    expect(h.deleted).toEqual([]);
  });
  it('the Saturday batches leave them out', async () => {
    const out = await watchBatches(db.client as never, WEEK);
    expect(out?.batches.flatMap((b) => b.athleteIds).sort()).toEqual([P1, P2, P3, RUNNER].sort());
  });
  it('two packs and the demo group with a goal: unclear, and the Saturday batches still give each pack its own paces', async () => {
    makeUnclear['2 groups']();
    db.tables.groups.find((x) => x.id === 'g-demo')!.pace_profile = { marathonGoal: 'SUB 2:32' };
    const out = await watchBatches(db.client as never, WEEK);
    const pace = (id: string) => out?.batches.find((b) => b.athleteIds.includes(id))?.workouts[0].steps?.[0].targetPaceMinPerKm;
    expect([pace(P1), pace(P2)]).toEqual([255, 265]);
  });
  it('the send only lists what a cleanup would take off, and deletes nothing', async () => {
    deliver(NOGROUP, CLUB_PLAN, addDaysToDateStr(today, 1), 'w-demo-nogroup');
    await push({ planId: CLUB_PLAN, workouts: PLAN.group1.workouts, athleteIds: everyone, byAthleteGroup: true });
    await Promise.all(h.after);
    expect(h.deleted).toEqual([]);
    expect(db.tables.workout_deliveries).toHaveLength(1);
  });
  it('a real member inside makes it a real group: unclear, so nobody is dropped', async () => {
    db.tables.athletes.find((x) => x.id === NOGROUP)!.group_id = 'g-demo';
    await push({ planId: CLUB_PLAN, workouts: PLAN.group1.workouts, athleteIds: [P1, ACAD, NOGROUP], byAthleteGroup: true });
    expect(h.pushed.map((x) => x.id).sort()).toEqual([P1, ACAD, NOGROUP].sort());
  });
});

// ── cleanup ────────────────────────────────────────────────────────────────────────────

const deliver = (athleteId: string, planId: string, date: string, gid: string, extra: Record<string, unknown> = {}) => {
  const id = uid();
  db.tables.workout_deliveries.push({ id, plan_id: planId, athlete_id: athleteId, workout_date: date, workout_key: `k-${gid}`, garmin_workout_id: gid, status: 'success', device_confirmed_at: null, ...extra });
  return id;
};
const tomorrow = addDaysToDateStr(today, 1);
const seedWatches = () => {
  const yesterday = addDaysToDateStr(today, -1);
  deliver(P1, CLUB_PLAN, tomorrow, 'w-p1');
  deliver(ACAD, CLUB_PLAN, tomorrow, 'w-acad-1');
  deliver(ACAD, CLUB_PLAN, today, 'w-acad-today'); // today's: may be on the wrist right now
  deliver(ACAD, CLUB_PLAN, yesterday, 'w-acad-past'); // done already: plan matching reads it
  deliver(ACAD, PERSONAL_PLAN, tomorrow, 'w-acad-own'); // their own week
  deliver(NOGROUP, CLUB_PLAN, tomorrow, 'w-nogroup');
  deliver(ELSEWHERE, CLUB_PLAN, tomorrow, 'w-elsewhere');
};
const STRAYS = { [ACAD]: ['w-acad-1'], [NOGROUP]: ['w-nogroup'], [ELSEWHERE]: ['w-elsewhere'] };
const strayMap = (out: { athletes: Array<{ athleteId: string; workouts: Array<{ garminWorkoutId: string }> }> }) =>
  Object.fromEntries(out.athletes.map((a) => [a.athleteId, a.workouts.map((w) => w.garminWorkoutId).sort()]));
const audit = () => {
  const row = db.tables.app_settings.find((r) => r.key === CLEANUP_AUDIT_KEY);
  return row ? JSON.parse(row.value) : null;
};

describe('cleanClubWeekStrays', () => {
  it('dry run lists who would be cleaned and writes nothing', async () => {
    seedWatches();
    const before = JSON.stringify(db.tables);
    const out = await cleanClubWeekStrays(db.client as never, { dryRun: true });
    expect(out.dryRun).toBe(true);
    expect(out.status).toBe('applied');
    expect(strayMap(out)).toEqual(STRAYS);
    expect(out.athletes.find((a) => a.athleteId === ELSEWHERE)?.reason).toBe('not-in-pace-group');
    expect(out.athletes.find((a) => a.athleteId === NOGROUP)?.reason).toBe('no-group');
    expect(h.deleted).toEqual([]);
    expect(JSON.stringify(db.tables)).toBe(before);
  });

  it("a stray is strictly future and never run: today's delivery and matched future ones are kept", async () => {
    const day2 = addDaysToDateStr(today, 2);
    deliver(ACAD, CLUB_PLAN, today, 'w-today');
    const ranByMatch = deliver(ACAD, CLUB_PLAN, day2, 'w-matched');
    db.tables.activity_plan_matches.push({ id: uid(), activity_id: uid(), athlete_id: ACAD, weekly_plan_id: CLUB_PLAN, workout_key: 'k-w-matched' });
    deliver(NOGROUP, CLUB_PLAN, day2, 'w-run-from-watch');
    db.tables.athlete_activities.push({ id: uid(), athlete_id: NOGROUP, garmin_workout_id: 'w-run-from-watch' });
    deliver(NOGROUP, CLUB_PLAN, day2, 'w-confirmed', { device_confirmed_at: '2026-12-01T06:00:00Z' });
    deliver(ELSEWHERE, CLUB_PLAN, day2, 'w-unmatched');
    const out = await cleanClubWeekStrays(db.client as never, { dryRun: true });
    expect(strayMap(out)).toEqual({ [ELSEWHERE]: ['w-unmatched'] });
    const real = await cleanClubWeekStrays(db.client as never, { dryRun: false, gapMs: 0, source: 'admin' });
    expect(h.deleted).toEqual(['w-unmatched']);
    expect(real.removed).toBe(1);
    expect(db.tables.workout_deliveries.some((r) => r.id === ranByMatch)).toBe(true);
    expect(db.tables.workout_deliveries).toHaveLength(4);
  });

  it("removes only non-pace-group athletes' future club workouts, and is idempotent", async () => {
    seedWatches();
    h.goneIds.add('w-elsewhere'); // already deleted on Garmin by hand: counts as removed
    const out = await cleanClubWeekStrays(db.client as never, { dryRun: false, gapMs: 0 });
    expect(h.deleted.sort()).toEqual(['w-acad-1', 'w-nogroup'].sort());
    expect(out.removed).toBe(3);
    expect(out.failed).toEqual([]);
    expect(db.tables.workout_deliveries.map((r) => r.garmin_workout_id).sort()).toEqual(['w-acad-own', 'w-acad-past', 'w-acad-today', 'w-p1'].sort());
    expect(audit()).toHaveLength(1);

    h.deleted = [];
    const again = await cleanClubWeekStrays(db.client as never, { dryRun: false, gapMs: 0 });
    expect(again.athletes).toEqual([]);
    expect(again.removed).toBe(0);
    expect(h.deleted).toEqual([]);
    expect(audit()).toHaveLength(1); // nothing done, nothing logged (not an admin run)
  });

  it('caps a run; the rest is deferred to the next one', async () => {
    seedWatches();
    const out = await cleanClubWeekStrays(db.client as never, { dryRun: false, gapMs: 0, maxDeletes: 2 });
    expect(out.removed).toBe(2);
    expect(out.deferred).toBe(1);
    expect(db.tables.workout_deliveries).toHaveLength(5);
  });

  it('an empty athlete list means nobody, not everyone', async () => {
    seedWatches();
    const out = await cleanClubWeekStrays(db.client as never, { dryRun: true, athleteIds: [] });
    expect(out.athletes).toEqual([]);
  });

  it('a push may only dry-run — a real run from source push throws before touching anything', async () => {
    seedWatches();
    await expect(cleanClubWeekStrays(db.client as never, { dryRun: false, source: 'push', gapMs: 0 })).rejects.toThrow(/dry-run/);
    expect(h.deleted).toEqual([]);
    expect(db.tables.workout_deliveries).toHaveLength(7);
  });

  it.each([...Object.keys(makeUnclear), 'no groups'])('with %s: not-applied, nothing listed or deleted', async (label) => {
    seedWatches();
    if (label === 'no groups') db.tables.groups.length = 0;
    else makeUnclear[label as keyof typeof makeUnclear]();
    for (const dryRun of [true, false]) {
      const out = await cleanClubWeekStrays(db.client as never, { dryRun, gapMs: 0, source: 'admin' });
      expect(out).toMatchObject({ status: 'not-applied', reason: PACE_GROUPS_UNCLEAR, athletes: [], removed: 0 });
    }
    expect(h.deleted).toEqual([]);
    expect(db.tables.workout_deliveries).toHaveLength(7);
  });
});

describe('after a club push', () => {
  it('deletes nothing; lists would-clean only for the athletes THIS push left out', async () => {
    seedWatches();
    h.user = user(COACH, 'coach');
    const res = await push({ planId: CLUB_PLAN, wholeWeek: true, batches: [{ workouts: PLAN.group1.workouts, athleteIds: [P1, ACAD] }] });
    const body = await res.json();
    await Promise.all(h.after);
    expect(h.deleted).toEqual([]);
    expect(db.tables.workout_deliveries.filter((r) => ['w-acad-1', 'w-nogroup', 'w-elsewhere'].includes(String(r.garmin_workout_id)))).toHaveLength(3);
    expect(audit()).toBeNull();
    // NOGROUP and ELSEWHERE have strays too, but this push didn't leave them out.
    expect(body.cleanup).toEqual({ dryRun: true, status: 'applied', wouldClean: [{ athleteId: ACAD, workouts: 1 }] });
  });

  it('reports not-applied when the groups are unclear — and still deletes nothing', async () => {
    seedWatches();
    makeUnclear['5 groups']();
    h.user = user(COACH, 'coach');
    const body = await (await push({ planId: CLUB_PLAN, wholeWeek: true, batches: [{ workouts: PLAN.group1.workouts, athleteIds: [P1, ACAD] }] })).json();
    await Promise.all(h.after);
    expect(body.cleanup).toBeUndefined(); // nobody was left out
    expect(h.deleted).toEqual([]);
  });

  it('does not run after a personal push', async () => {
    seedWatches();
    h.user = user(COACH, 'coach');
    const body = await (await push({ planId: PERSONAL_PLAN, workouts: [run(300)], athleteIds: [ACAD] })).json();
    await Promise.all(h.after);
    expect(h.deleted).toEqual([]);
    expect(body.cleanup).toBeUndefined();
  });
});

const cleanup = (body: unknown) => cleanupRoute.POST(new Request('http://x/api/admin/club-week/cleanup', {
  method: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify(body),
}));

describe('POST /api/admin/club-week/cleanup', () => {
  it('401 without a session, 403 for a runner and for a coach', async () => {
    h.user = null;
    expect((await cleanup({ dryRun: true })).status).toBe(401);
    h.user = user(RUNNER, 'runner');
    expect((await cleanup({ dryRun: true })).status).toBe(403);
    h.user = user(COACH, 'coach');
    expect((await cleanup({ dryRun: true })).status).toBe(403);
  });

  it('400 unless dryRun is an explicit boolean — a bare POST deletes nothing', async () => {
    seedWatches();
    h.user = user(ADMIN, 'admin');
    expect((await cleanup({})).status).toBe(400);
    expect((await cleanup({ dryRun: 'false' })).status).toBe(400);
    expect((await cleanup({ dryRun: true, week: 'soon' })).status).toBe(400);
    expect(h.deleted).toEqual([]);
  });

  it('admin dry run: who and which workouts, nothing written', async () => {
    seedWatches();
    h.user = user(ADMIN, 'admin');
    const res = await cleanup({ dryRun: true, week: WEEK });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.athletes.map((a: { athleteId: string }) => a.athleteId).sort()).toEqual([ACAD, NOGROUP, ELSEWHERE].sort());
    expect(body.status).toBe('applied');
    expect(h.deleted).toEqual([]);
    expect(audit()).toBeNull();
    expect(db.tables.workout_deliveries).toHaveLength(7);
  });

  it('admin real run: removes them and writes an audit row naming the admin', async () => {
    seedWatches();
    h.user = user(ADMIN, 'admin');
    const body = await (await cleanup({ dryRun: false })).json();
    expect(body.removed).toBe(3);
    expect(h.deleted.sort()).toEqual(['w-acad-1', 'w-elsewhere', 'w-nogroup']);
    expect(audit()?.[0]).toMatchObject({ source: 'admin', by: { athleteId: ADMIN, name: 'admin' }, removed: 3 });
  });

  it('admin real run with unclear pace groups: not-applied, deletes nothing', async () => {
    seedWatches();
    makeUnclear['an unparsable goal']();
    h.user = user(ADMIN, 'admin');
    const res = await cleanup({ dryRun: false });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'not-applied', reason: 'pace groups unclear', removed: 0 });
    expect(h.deleted).toEqual([]);
    expect(db.tables.workout_deliveries).toHaveLength(7);
  });

  it('a super user without the admin role may run it', async () => {
    h.user = user(COACH, 'coach', { isSuperUser: true });
    expect((await cleanup({ dryRun: true })).status).toBe(200);
  });
});
