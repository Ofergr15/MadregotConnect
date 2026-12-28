import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';

/**
 * THE SATURDAY SCREEN'S SEND, from the stored week to the watch: GET week-setup/watches, then
 * POST garmin/push-workouts, then the real delivery against a fake Garmin account.
 *
 * A week stored flat (`{ workouts }`: the plan builder, the PDF import) gave no batches, and the
 * empty send that followed answered 200: a coach was told it went out and nobody got it.
 */

let db: ReturnType<typeof createMemoryDb>;
const g = vi.hoisted(() => ({ next: 1, calls: 0, account: new Map<string, { who: string; date?: string; text: string[]; name: string }>(), notified: [] as string[] }));

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async (n: { athleteId: string }) => { g.notified.push(n.athleteId); } }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: true }) }));
vi.mock('@/lib/quality-session/server', () => ({ loadQualityWorkout: async () => null }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: async () => undefined }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => undefined }));
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class {
    constructor(private auth: { who: string }) {}
    async createWorkout(w: { workoutName: string; workoutSegments: Array<{ workoutSteps: Array<{ description?: string }> }> }) {
      g.calls++;
      const id = String(g.next++);
      g.account.set(id, { who: this.auth.who, name: w.workoutName, text: w.workoutSegments[0].workoutSteps.map((s) => s.description ?? '') });
      return id;
    }
    async scheduleWorkout(id: string, date: string) { g.account.get(id)!.date = date; }
    async deleteWorkout(id: string) { g.calls++; g.account.delete(id); }
    async verifyWorkoutOnAccount(id: string) { if (!g.account.has(id)) throw new Error('not on account'); }
  },
}));
const staff = { athleteId: 'coach', name: 'coach', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: true };
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: staff }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller: staff }) }));

const { GET } = await import('@/app/api/week-setup/watches/route');
const { POST } = await import('@/app/api/garmin/push-workouts/route');
const { packCopies, packWeekForWatch } = await import('@/lib/plans/pack-copies');
const { planWatchChanges } = await import('@/lib/watch/changes');
const { pushOwnWeek } = await import('@/lib/watch/own-week');
const { resendOwnDay } = await import('@/lib/watch/resend-day');
const { splitIntoGroups } = await import('@/lib/ai/splitGroups');
const { laneWorkouts } = await import('@/lib/academy/group-lane');

// Next week, so every day of it is ahead of "today".
const WEEK = addDaysToDateStr(planWeekStartOf(israelToday()), 7);
const step = (o: Record<string, unknown>) => ({ order: 1, type: 'active', durationType: 'time', durationValue: 1200, targetType: 'pace', ...o });
/** Sunday: every pack's pace in the coach's brackets. Tuesday: only in the fields. Thursday: one pace for all. */
const SUN = { dayOfWeek: 0, name: 'ראשון', steps: [step({ targetPaceMinPerKm: 255, targetPaceMaxPerKm: 255, notes: '4:15 (4:25) ((4:35))', group2Pace: { min: 265, max: 265 }, group3Pace: { min: 275, max: 275 } })] };
const TUE = { dayOfWeek: 2, name: 'שלישי', steps: [step({ targetPaceMinPerKm: 200, targetPaceMaxPerKm: 200, notes: 'ג׳ל', group2Pace: { min: 210, max: 210 }, group3Pace: { min: 220, max: 220 } })] };
const THU = { dayOfWeek: 4, name: 'חמישי', steps: [step({ targetPaceMinPerKm: 300, targetPaceMaxPerKm: 330, notes: '5:00-5:30 קל' })] };
const FLAT = { workouts: [THU, SUN, TUE] } as never;
const GROUPED = splitIntoGroups(FLAT);
const ONLY_FIRST = { group1: GROUPED.group1 };

const P1 = uid(), P2 = uid(), P3 = uid(), OWN_DAY = uid();
const ACAD = uid(), NOGROUP = uid(), PENDING = uid(), NOWATCH = uid(), REMOVED = uid();
let PLAN: string;

function club(parsed: unknown, status = 'pushed') {
  PLAN = uid();
  db.tables.weekly_plans.push({ id: PLAN, coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, parsed_workouts: parsed, status, created_at: '2026-12-01' });
}

beforeEach(() => {
  g.next = 1; g.calls = 0; g.account.clear(); g.notified = [];
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'coach_id', 'name', 'email', 'garmin_auth', 'has_garmin', 'is_academy', 'status', 'group_id', 'role', 'approved', 'extra_roles', 'is_super_user', 'dob', 'birth_date'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
      groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
      workout_deliveries: ['id', 'plan_id', 'athlete_id', 'workout_date', 'workout_data', 'workout_key', 'garmin_workout_id', 'status', 'error_message', 'created_at', 'device_confirmed_at'],
      app_settings: ['key', 'value', 'updated_at'],
      activity_plan_matches: ['id', 'activity_id', 'athlete_id', 'weekly_plan_id', 'workout_key'],
      athlete_activities: ['id', 'athlete_id', 'garmin_workout_id'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
    },
  });
  const group = (id: string, goal: string, at: string) => ({ id, coach_id: COACH_ID, name: id, pace_profile: { marathonGoal: goal }, created_at: at });
  db.tables.groups.push(group('g2', 'SUB 2:35', '2026-01-02'), group('g1', 'SUB 2:30', '2026-01-01'), group('g3', 'SUB 2:45', '2026-01-03'));
  const a = (id: string, name: string, o: Record<string, unknown> = {}) => db.tables.athletes.push({
    id, name, coach_id: COACH_ID, email: null, garmin_auth: { who: id }, has_garmin: true, is_academy: false, status: 'active', group_id: null,
    role: 'runner', approved: true, extra_roles: null, is_super_user: false, ...o,
  });
  a(P1, 'p1', { group_id: 'g1' }); a(P2, 'p2', { group_id: 'g2' }); a(P3, 'p3', { group_id: 'g3' });
  a(ACAD, 'academy only', { is_academy: true }); a(NOGROUP, 'no group');
  a(PENDING, 'waiting', { group_id: 'g1', approved: false });
  a(NOWATCH, 'no watch', { group_id: 'g1', garmin_auth: null, has_garmin: false });
  a(REMOVED, 'removed', { group_id: 'g1', status: 'removed' });
});

const prepare = (only?: string[]) => GET(new Request(`http://x/api/week-setup/watches?week=${WEEK}${only ? `&only=${only.join(',')}` : ''}`));
const post = (body: Record<string, unknown>) => POST(new Request('http://x/api/garmin/push-workouts', { method: 'POST', body: JSON.stringify({ planId: PLAN, weekStartDate: WEEK, ...body }) }) as never);
/** What the web and the app do: prepare, stop on an error, else post it. */
async function sendWeek(only?: string[]) {
  const prep = await prepare(only);
  if (!prep.ok) return prep;
  const { planId, batches } = await prep.json();
  return post({ planId, batches, wholeWeek: true, notifyAthletes: true, ...(only ? { resend: true } : {}) });
}
const watchOf = (id: string) => [...g.account.values()].filter((w) => w.who === id).sort((x, y) => x.date!.localeCompare(y.date!));
const texts = (id: string) => watchOf(id).map((w) => w.text[0]);
const ALL_PACES = ['4:15 (4:25) ((4:35))', '3:20 (3:30) ((3:40)) ג׳ל', '5:00–5:30 קל'];

describe('each way a club week is stored reaches every pack', () => {
  it.each([['flat (plan builder, PDF import)', FLAT], ['a list per pack (web planner)', GROUPED]])('%s', async (_n, parsed) => {
    club(parsed);
    const res = await sendWeek();
    expect(res.status).toBe(200);
    expect((await res.json()).results.map((r: { status: string }) => r.status)).toEqual(['success', 'success', 'success']);
    for (const id of [P1, P2, P3]) {
      expect(texts(id)).toEqual(ALL_PACES);
      expect(watchOf(id).map((w) => w.date)).toEqual([0, 2, 4].map((d) => addDaysToDateStr(WEEK, d)));
    }
    expect(g.account.size).toBe(9);
    expect(db.tables.weekly_plans[0].status).toBe('pushed');
  });

  it("the flat week's batches carry each pack's own paces, the ones the runner's week shows", async () => {
    club(FLAT);
    const { batches, runners } = await (await prepare()).json();
    expect(runners).toBe(3);
    const pace = (id: string) => batches.find((b: { athleteIds: string[] }) => b.athleteIds.includes(id)).workouts.map((w: { steps: Array<{ targetPaceMinPerKm: number }> }) => w.steps[0].targetPaceMinPerKm);
    for (const [id, lane] of [[P1, 1], [P2, 2], [P3, 3]] as const) {
      const shown = [...laneWorkouts(FLAT, lane)].sort((x, y) => x.dayOfWeek - y.dayOfWeek).map((w) => w.steps[0].targetPaceMinPerKm);
      expect(pace(id)).toEqual(shown);
    }
    expect(pace(P3)).toEqual([275, 220, 300]);
  });

  it('a week stored with pack 1 only: packs 2–3 get the week they see on their phone', async () => {
    club(ONLY_FIRST);
    expect((await sendWeek()).status).toBe(200);
    for (const id of [P1, P2, P3]) expect(watchOf(id)).toHaveLength(3);
  });

  it('a pack whose list is stored empty gets nothing, and the others still get theirs', async () => {
    club({ ...GROUPED, group3: { workouts: [] } });
    expect((await sendWeek()).status).toBe(200);
    expect(watchOf(P1)).toHaveLength(3);
    expect(watchOf(P2)).toHaveLength(3);
    expect(watchOf(P3)).toEqual([]);
    expect(g.notified).not.toContain(P3);
  });

  it("a mixed week: a pack's own list wins, the rest come off the shared one", async () => {
    club({ workouts: [SUN], group3: { workouts: [{ ...THU, name: 'קל' }] } });
    expect((await sendWeek()).status).toBe(200);
    expect(watchOf(P1).map((w) => w.date)).toEqual([WEEK]);
    expect(watchOf(P2).map((w) => w.date)).toEqual([WEEK]);
    expect(watchOf(P3).map((w) => w.date)).toEqual([addDaysToDateStr(WEEK, 4)]);
  });
});

describe('who is left out', () => {
  it('no academy-only trainee, no unplaced member, nobody waiting for approval, removed or without a watch', async () => {
    club(FLAT);
    await sendWeek();
    expect([...new Set([...g.account.values()].map((w) => w.who))].sort()).toEqual([P1, P2, P3].sort());
    expect(g.notified.sort()).toEqual([P1, P2, P3].sort());
  });

  it('nor the academy-only trainee when the pace groups are unclear (the middle-pack default)', async () => {
    db.tables.groups.pop();
    club(FLAT);
    const { batches } = await (await prepare()).json();
    const ids = batches.flatMap((b: { athleteIds: string[] }) => b.athleteIds);
    expect(ids).not.toContain(ACAD);
    expect(ids).not.toContain(PENDING);
  });

  it("a trainee's personal day is not covered by the club's", async () => {
    const personal = uid();
    db.tables.athletes.push({ ...db.tables.athletes[0], id: OWN_DAY, name: 'own day', garmin_auth: { who: OWN_DAY }, is_academy: true });
    db.tables.weekly_plans.push({ id: personal, coach_id: COACH_ID, athlete_id: OWN_DAY, week_start_date: WEEK, parsed_workouts: { workouts: [] }, status: 'pushed', created_at: '2026-12-02' });
    db.tables.workout_deliveries.push({ id: uid(), plan_id: personal, athlete_id: OWN_DAY, workout_date: addDaysToDateStr(WEEK, 2), workout_key: 'k', garmin_workout_id: 'own', status: 'success', created_at: '2026-12-02' });
    club(FLAT);
    await sendWeek();
    expect(watchOf(OWN_DAY).map((w) => w.date)).toEqual([WEEK, addDaysToDateStr(WEEK, 4)]);
  });
});

describe('nothing to send is a failure', () => {
  it.each([['no workouts', { workouts: [] }], ['every pack empty', { group1: { workouts: [] }, group2: { workouts: [] }, group3: { workouts: [] } }]])('%s: 409, and nothing is recorded or told', async (_n, parsed) => {
    club(parsed, 'draft');
    const res = await sendWeek();
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('nothing_to_send');
    expect(db.tables.weekly_plans[0].status).toBe('draft');
    expect(db.tables.app_settings).toEqual([]);
  });

  it.each([['no batches', { batches: [], wholeWeek: true }], ['a batch of nobody', { batches: [{ workouts: [SUN], athleteIds: [] }] }],
    ['a batch with no workouts', { batches: [{ workouts: [], athleteIds: [P1] }] }], ['the single form', { workouts: [], athleteIds: [P1] }]])('POST with %s: 409', async (_n, body) => {
    club(GROUPED, 'pushed');
    const res = await post(body);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('nothing_to_send');
    expect(g.calls).toBe(0);
    expect(g.notified).toEqual([]);
    expect(db.tables.weekly_plans[0].status).toBe('pushed');
  });

  it('one empty batch among full ones: those runners come back failed, not delivered', async () => {
    club(GROUPED);
    const { results } = await (await post({ batches: [{ workouts: GROUPED.group1.workouts, athleteIds: [P1] }, { workouts: [], athleteIds: [P3] }], wholeWeek: true })).json();
    expect(Object.fromEntries(results.map((r: { athleteId: string; status: string }) => [r.athleteId, r.status]))).toEqual({ [P1]: 'success', [P3]: 'failed' });
    expect(g.notified).toEqual([P1]);
  });

  it('taking skipped sessions off a watch is still a send', async () => {
    club(GROUPED);
    expect((await post({ batches: [{ workouts: [], athleteIds: [P1], removedKeys: ['day-0-part-1-single'] }] })).status).toBe(200);
  });

  it('a failed read is an error, never "nobody"', async () => {
    club(FLAT);
    const from = db.client.from;
    db.client.from = (t: string) => (t === 'athletes' ? { select: () => { const q = { eq: () => q, then: (ok: (v: unknown) => unknown) => ok({ data: null, error: { message: 'down' } }) }; return q; } } : from(t));
    await expect(prepare()).rejects.toThrow('down');
  });
});

describe('sending again', () => {
  it('replaces, never doubles; and preparing alone touches no watch', async () => {
    club(FLAT);
    await prepare();
    expect(g.calls).toBe(0);
    await sendWeek();
    await sendWeek();
    expect(g.account.size).toBe(9);
    expect(db.tables.workout_deliveries).toHaveLength(9);
  });

  it('to the ones who failed: only them', async () => {
    club(FLAT);
    await sendWeek();
    const before = [...g.account.keys()].filter((k) => g.account.get(k)!.who !== P2);
    expect((await sendWeek([P2])).status).toBe(200);
    expect([...g.account.keys()].filter((k) => g.account.get(k)!.who !== P2)).toEqual(before);
    expect(watchOf(P2)).toHaveLength(3);
  });

  it("the history screens' re-push of a flat week gives each their own pack's copy", async () => {
    club(FLAT);
    const res = await post({ workouts: [], athleteIds: [P1, P3], byAthleteGroup: true });
    expect(res.status).toBe(200);
    expect(texts(P1)).toEqual(ALL_PACES);
    expect(texts(P3)).toEqual(ALL_PACES);
  });
});

describe('the other doors agree', () => {
  it.each([['flat', FLAT], ['pack 1 only', ONLY_FIRST], ['per pack', GROUPED]])("%s: the runner's own send puts the same workouts there, and nothing reads as out of date", async (_n, parsed) => {
    club(parsed);
    await sendWeek();
    const sent = watchOf(P3).map((w) => [w.date, ...w.text]);
    expect((await planWatchChanges(PLAN)).staleAthletes).toEqual([]);
    expect((await pushOwnWeek(P3, WEEK)).status).toBe('ok');
    expect(watchOf(P3).map((w) => [w.date, ...w.text])).toEqual(sent);
    expect((await resendOwnDay(P3, addDaysToDateStr(WEEK, 2))).status).toBe('ok');
    expect(watchOf(P3).map((w) => [w.date, ...w.text])).toEqual(sent);
  });

  it("a watch holding the plan builder's own send is up to date, until the week changes", async () => {
    club(FLAT);
    // What plan-builder publish sends today: the flat list as it is, to every pack.
    const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');
    const { normalizeWorkoutParts } = await import('@/lib/plans/normalize-plan');
    await pushWeekToAthlete({ supabase: db.client, athlete: db.tables.athletes.find((x) => x.id === P2) as never, plannedWorkouts: normalizeWorkoutParts(FLAT).workouts, weekStartDate: WEEK, planId: PLAN, paceTarget: false, notify: false, cleanDayOnce: true });
    expect((await planWatchChanges(PLAN)).days).toEqual([]);
    db.tables.weekly_plans[0].parsed_workouts = { workouts: [THU, { ...SUN, steps: [step({ ...SUN.steps[0], durationValue: 1800 })] }, TUE] };
    expect(await planWatchChanges(PLAN)).toMatchObject({ days: [{ dayOfWeek: 0, stale: [P2] }] });
  });
});

/** After the week went out: whoever has it and not a workout added since is told of, and nobody else (R-watch, finding 2). */
describe('a workout added after the week was sent', () => {
  const WED = { dayOfWeek: 3, name: 'רביעי', steps: [step({ targetPaceMinPerKm: 320, targetPaceMaxPerKm: 320, notes: 'קל' })] };
  const TUE_PM = { dayOfWeek: 2, name: 'שלישי ערב', steps: [step({ targetPaceMinPerKm: 330, targetPaceMaxPerKm: 330, notes: 'ערב' })] };
  const day = (d: number) => addDaysToDateStr(WEEK, d);
  const save = (...workouts: unknown[]) => { db.tables.weekly_plans.find((p) => p.id === PLAN)!.parsed_workouts = { workouts }; };
  const told = async (from?: string) => (await planWatchChanges(PLAN, undefined, from)).days.map((d) => [d.dayOfWeek, [...d.stale].sort()]);
  const ALL = [P1, P2, P3].sort();
  const wed = (id: string) => watchOf(id).filter((w) => w.date === day(3)).length;
  /** What "update the watches" does: the days it was told of, to whom it was told of. */
  const update = async () => {
    const { days, staleAthletes } = await planWatchChanges(PLAN);
    const { batches } = await (await prepare(staleAthletes)).json();
    const only = batches.map((b: { workouts: Array<{ dayOfWeek: number }> }) => ({ ...b, workouts: b.workouts.filter((w) => days.some((d) => d.dayOfWeek === w.dayOfWeek)) }));
    return post({ batches: only, wholeWeek: false, resend: true });
  };
  beforeEach(async () => { club(FLAT); await sendWeek(); });

  it('on a rest day: everybody who has the week, and the update puts it there and clears it', async () => {
    expect(await told()).toEqual([]);
    save(SUN, TUE, WED, THU);
    expect(await planWatchChanges(PLAN)).toMatchObject({ days: [{ dayOfWeek: 3, date: day(3) }], staleAthletes: expect.arrayContaining(ALL) });
    expect((await update()).status).toBe(200);
    for (const id of ALL) expect(wed(id)).toBe(1);
    expect(await told()).toEqual([]);
  });

  it('beside another one: only the new one is told of, though the first has another key now', async () => {
    save(SUN, TUE, TUE_PM, THU);
    const { days } = await planWatchChanges(PLAN);
    expect(days.map((d) => [d.dayOfWeek, d.key.includes('part-2'), d.stale.length])).toEqual([[2, true, 3]]);
    expect((await update()).status).toBe(200);
    expect(watchOf(P1).filter((w) => w.date === day(2))).toHaveLength(2);
    expect(await told()).toEqual([]);
  });

  it('the same workout twice on a day: the second is missing', async () => {
    save(SUN, TUE, TUE, THU);
    expect((await planWatchChanges(PLAN)).days).toMatchObject([{ dayOfWeek: 2, stale: expect.arrayContaining(ALL) }]);
  });

  it('all they got is behind them, and the new one is ahead', async () => {
    save(SUN, TUE, THU, { ...WED, dayOfWeek: 6 });
    expect(await told(day(5))).toEqual([[6, ALL]]);
  });

  it('a day that has passed, a workout with no steps, a week that is over: nothing', async () => {
    save(SUN, TUE, WED, THU);
    expect(await told(day(4))).toEqual([]);
    expect(await told(day(7))).toEqual([]);
    save(SUN, TUE, { ...WED, steps: [] }, THU);
    expect(await told()).toEqual([]);
  });

  it('only a pack that has it', async () => {
    db.tables.weekly_plans[0].parsed_workouts = { workouts: [SUN, TUE, THU], group3: { workouts: [SUN, TUE, WED, THU] } };
    expect((await told()).filter(([d]) => d === 3)).toEqual([[3, [P3]]]);
  });

  it.each([
    ['no watch any more', { has_garmin: false, garmin_auth: null }], ['academy only now', { is_academy: true, group_id: null }],
    ['in no pack', { group_id: null }], ['removed', { status: 'removed' }], ['waiting for approval', { approved: false }],
  ])('not one who is %s', async (_n, over) => {
    Object.assign(db.tables.athletes.find((a) => a.id === P2)!, over);
    save(SUN, TUE, WED, THU);
    expect(await told()).toEqual([[3, [P1, P3].sort()]]);
  });

  it('nor one who got nothing of this week', async () => {
    db.tables.workout_deliveries = db.tables.workout_deliveries.filter((r) => r.athlete_id !== P2);
    save(SUN, TUE, WED, THU);
    expect(await told()).toEqual([[3, [P1, P3].sort()]]);
  });

  it("nor on a race's day, sent or not yet, or a day of their own coach's", async () => {
    const own = (id: string, parsed: unknown) => { const pid = uid(); db.tables.weekly_plans.push({ id: pid, coach_id: COACH_ID, athlete_id: id, week_start_date: WEEK, parsed_workouts: parsed, status: 'pushed', created_at: '2026-12-02' }); return pid; };
    own(P1, { manual: true, personalDays: [3], workouts: [WED] });
    const mine = own(P2, { manual: true, workouts: [WED] });
    db.tables.workout_deliveries.push({ id: uid(), plan_id: mine, athlete_id: P2, workout_date: day(3), workout_key: 'k', garmin_workout_id: 'own', status: 'success', created_at: '2026-12-02' });
    save(SUN, TUE, WED, THU);
    expect(await told()).toEqual([[3, [P3]]]);
  });

  it('nor one it is on its way to; one that stopped on the way long ago is told of', async () => {
    save(SUN, TUE, WED, THU);
    const { days } = await planWatchChanges(PLAN);
    const row = { id: uid(), plan_id: PLAN, athlete_id: P2, workout_date: day(3), workout_key: days[0].key, garmin_workout_id: '', status: 'pending', created_at: new Date().toISOString() };
    db.tables.workout_deliveries.push(row);
    expect(await told()).toEqual([[3, [P1, P3].sort()]]);
    row.created_at = '2026-12-01T00:00:00Z';
    expect(await told()).toEqual([[3, ALL]]);
  });

  it('the picks could not be read: an error, not "up to date"', async () => {
    save(SUN, TUE, WED, THU);
    const from = db.client.from;
    db.client.from = (t: string) => (t === 'app_settings' ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: new Error('down') }) }) }) } : from(t));
    await expect(planWatchChanges(PLAN)).rejects.toThrow('down');
  });
});

describe('a session a runner was sent the week without', () => {
  const mine = (drop: number) => { const all = packWeekForWatch(packCopies(FLAT)!, 'group1'); return { workouts: all.filter((w) => w.dayOfWeek !== drop), athleteIds: [P1], removedKeys: all.filter((w) => w.dayOfWeek === drop).map((w) => w.workoutKey) }; };
  const told = async () => (await planWatchChanges(PLAN)).days.map((d) => [d.dayOfWeek, d.stale]);

  it('is not missing, also after another day of it was sent again; sent the whole week later, it is theirs again', async () => {
    club(FLAT);
    expect((await post({ batches: [mine(2)], wholeWeek: true })).status).toBe(200);
    expect(watchOf(P1)).toHaveLength(2);
    expect(await told()).toEqual([]);
    await post({ batches: [{ workouts: mine(2).workouts.filter((w) => w.dayOfWeek === 4), athleteIds: [P1] }], wholeWeek: false, resend: true });
    expect(await told()).toEqual([]);
    await sendWeek([P1]);
    expect(watchOf(P1)).toHaveLength(3);
    db.tables.workout_deliveries = db.tables.workout_deliveries.filter((r) => r.workout_date !== addDaysToDateStr(WEEK, 2));
    expect(await told()).toEqual([[2, [P1]]]);
  });

  it('left out in a send of some days: the same', async () => {
    club(FLAT);
    await sendWeek([P1]);
    await post({ batches: [{ ...mine(2), workouts: [] }], wholeWeek: false });
    expect(watchOf(P1)).toHaveLength(2);
    expect(await told()).toEqual([]);
  });

  it('only some days were ever sent: the others are not missing, and a second workout on a sent day is', async () => {
    club(FLAT);
    await post({ batches: [{ workouts: mine(2).workouts.filter((w) => w.dayOfWeek === 0), athleteIds: [P1] }], wholeWeek: false });
    expect(await told()).toEqual([]);
    db.tables.weekly_plans[0].parsed_workouts = { workouts: [SUN, { ...SUN, name: 'ערב' }, TUE, THU] };
    expect(await told()).toEqual([[0, [P1]]]);
  });
});

describe('left out for a runner on purpose stays out, whatever changes after', () => {
  const TUE_PM = { ...TUE, name: 'שלישי ערב', steps: [step({ targetPaceMinPerKm: 330, targetPaceMaxPerKm: 330, notes: 'ערב' })] };
  const THU2 = { ...THU, steps: [step({ ...THU.steps[0], durationValue: 2400 })] };
  const day = (d: number) => addDaysToDateStr(WEEK, d);
  const save = (...workouts: unknown[]) => { db.tables.weekly_plans[0].parsed_workouts = { workouts }; };
  const week1 = () => packWeekForWatch(packCopies(db.tables.weekly_plans[0].parsed_workouts)!, 'group1');
  const told = async () => (await planWatchChanges(PLAN)).days.map((d) => [d.dayOfWeek, [...d.stale].sort()]);
  const on = (id: string, d: number) => watchOf(id).filter((w) => w.date === day(d)).map((w) => w.name);
  const record = () => JSON.parse(db.tables.app_settings.find((r) => r.key === 'week_watch_results')!.value)[WEEK];
  /** The app's update: every changed day, to everybody who was told of. */
  const updateAll = async () => {
    const { days, staleAthletes } = await planWatchChanges(PLAN);
    const { batches } = await (await prepare(staleAthletes)).json();
    return post({ batches: batches.map((b: { workouts: Array<{ dayOfWeek: number }> }) => ({ ...b, workouts: b.workouts.filter((w) => days.some((d) => d.dayOfWeek === w.dayOfWeek)) })), wholeWeek: false, resend: true });
  };
  /** The week to everybody, runner 1 without Tuesday. */
  const without = async (key = week1().filter((w) => w.dayOfWeek === 2).map((w) => w.workoutKey)) => {
    const { batches } = await (await prepare([P2, P3])).json();
    await post({ batches: [...batches, { workouts: week1().filter((w) => !key.includes(w.workoutKey)), athleteIds: [P1], removedKeys: key }], wholeWeek: true });
  };

  it('told of Thursday only, and Tuesday changed for the others: Tuesday does not come with it, and stays out after', async () => {
    club(FLAT); await without();
    save(SUN, { ...TUE, steps: [step({ ...TUE.steps[0], durationValue: 900 })] }, THU2);
    expect(await told()).toEqual([[2, [P2, P3].sort()], [4, [P1, P2, P3].sort()]]);
    expect((await updateAll()).status).toBe(200);
    expect(on(P1, 2)).toEqual([]);
    expect(on(P1, 4)).toHaveLength(1);
    expect(await told()).toEqual([]);
    save(SUN, TUE, THU2);
    expect(await told()).toEqual([[2, [P2, P3].sort()]]);
  });

  it('a second workout on the day that was left out: not told of, and neither of the two arrives', async () => {
    club(FLAT); await without();
    save(SUN, TUE, TUE_PM, THU2);
    expect(await told()).toEqual([[2, [P2, P3].sort()], [4, [P1, P2, P3].sort()]]);
    await updateAll();
    expect(on(P1, 2)).toEqual([]);
    expect(on(P2, 2)).toHaveLength(2);
    expect(await told()).toEqual([]);
  });

  /** What this runner's rows of a day are, whatever their status: a send that touched the day changes it. */
  const rowsOf = (id: string, d: number) => structuredClone(db.tables.workout_deliveries.filter((r) => r.athlete_id === id && r.workout_date === day(d)));
  const third = (s = 1200) => ({ ...TUE_PM, name: 'שלישי 3', steps: [step({ ...TUE_PM.steps[0], durationValue: s })] });
  const edited = { ...TUE, steps: [step({ ...TUE.steps[0], durationValue: 900 })] };

  it.each([
    ['one of two, and the other is edited', [TUE, TUE_PM], 1, [edited, TUE_PM]],
    ['the last of three, then cancelled for everybody', [TUE, TUE_PM, third()], 2, [edited, TUE_PM]],
    ['the middle of three, then cancelled, so the third gets its number', [TUE, TUE_PM, third()], 1, [edited, third()]],
    ['the first of two, then cancelled, so the other is the day\'s only one', [TUE, TUE_PM], 0, [{ ...TUE_PM, name: 'x' }]],
    ['one of two, and they changed places', [TUE, TUE_PM], 1, [TUE_PM, TUE]],
    ['one of two, and its kind changed', [TUE, TUE_PM], 1, [{ ...edited, partKind: 'morning' }, { ...TUE_PM, partKind: 'evening' }]],
  ])('left out: %s: the update leaves that day of theirs as it is, and the rest of the week reaches them', async (_n, before, out, after) => {
    club({ workouts: [SUN, ...before, THU] });
    await without([week1().filter((w) => w.dayOfWeek === 2)[out].workoutKey]);
    const was = [on(P1, 2), rowsOf(P1, 2)];
    expect(was[1]).toHaveLength(before.length - 1);
    save(SUN, ...after, THU2);
    expect((await updateAll()).status).toBe(200);
    expect([on(P1, 2), rowsOf(P1, 2)]).toEqual(was);
    expect(rowsOf(P1, 4)[0].workout_data.workoutSegments[0].workoutSteps[0].endConditionValue).toBe(2400);
    expect(on(P2, 2)).toHaveLength(after.length);
    // The same after an earlier update that failed and left their rows so.
    for (const r of db.tables.workout_deliveries) if (r.athlete_id === P1 && r.workout_date === day(2)) r.status = 'failed';
    const failed = rowsOf(P1, 2);
    await updateAll();
    const { batches } = await (await prepare([P1])).json();
    await post({ batches, wholeWeek: false, resend: true });
    expect([on(P1, 2), rowsOf(P1, 2)]).toEqual([was[0], failed]);
  });

  it('only that day, to that runner: not sent, and the answer says why; they stay among those whose watch is not up to date', async () => {
    club({ workouts: [SUN, TUE, TUE_PM, THU] });
    await without([week1().filter((w) => w.dayOfWeek === 2)[1].workoutKey]);
    save(SUN, edited, TUE_PM, THU);
    await updateAll();
    expect(await told()).toEqual([[2, [P1]]]);
    const calls = g.calls, res = await updateAll();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain('ולסמן שוב מה לא לשלוח');
    expect(g.calls).toBe(calls);
  });

  /** `watch_send_preview` for the coach who sends. */
  const turnOn = () => {
    db.tables.athletes.push({ id: 'coach', name: 'coach', coach_id: COACH_ID, garmin_auth: null, has_garmin: false, is_academy: false, status: 'active', group_id: null, role: 'coach', approved: true, extra_roles: null, is_super_user: false });
    db.tables.feature_enablements.push({ feature: 'watch_send_preview', scope_type: 'athlete', scope_id: 'coach', enabled: true });
  };
  /** "Update the watches" after a day was taken out: its sessions come off, with nothing sent beside them. */
  const takeOff = (ids: string[], removedKeys: Array<string | undefined>) => post({ batches: [{ workouts: [], athleteIds: ids, removedKeys }], wholeWeek: false, resend: true });

  it('the switch is off: a day taken out for everybody is kept under its own key, as it was before', async () => {
    club(FLAT);
    await sendWeek([P1, P2, P3]);
    const thu = week1().filter((w) => w.dayOfWeek === 4).map((w) => w.workoutKey);
    save(SUN, TUE);
    expect((await takeOff([P1, P2, P3], thu)).status).toBe(200);
    expect(on(P1, 4)).toEqual([]);
    for (const days of [record().days[P1], record().days[P2], record().days[P3]]) {
      expect(Object.keys(days)).toContain(thu[0]);
      expect(Object.keys(days)).not.toContain('4');
    }
    save(SUN, TUE, THU);
    expect(await told()).toEqual([]);
  });

  it('without the evening for one runner, then the whole day taken out and put back: still theirs to be without', async () => {
    turnOn();
    club({ workouts: [SUN, TUE, TUE_PM, THU] });
    const [am, pm] = week1().filter((w) => w.dayOfWeek === 2).map((w) => w.workoutKey);
    await without([pm]);
    expect(on(P1, 2)).toEqual(['שלישי']);
    save(SUN, THU);
    expect((await takeOff([P1], [am])).status).toBe(200);
    expect((await takeOff([P2, P3], [am, pm])).status).toBe(200);
    expect([on(P1, 2), on(P2, 2)]).toEqual([[], []]);
    save(SUN, TUE, TUE_PM, THU);
    expect(await told()).toEqual([[2, [P2, P3].sort()], [2, [P2, P3].sort()]]); // the morning and the evening
    await updateAll();
    expect(on(P1, 2)).toEqual([]);
    expect(on(P2, 2)).toHaveLength(2);
  });

  it('a day that became a rest, and then has a workout again: it reaches them', async () => {
    turnOn();
    club(FLAT);
    await sendWeek([P1, P2, P3]);
    const thu = week1().filter((w) => w.dayOfWeek === 4).map((w) => w.workoutKey);
    save(SUN, TUE, { dayOfWeek: 4, name: 'מנוחה', steps: [] });
    expect((await takeOff([P1, P2, P3], thu)).status).toBe(200);
    expect(on(P1, 4)).toEqual([]);
    save(SUN, TUE, THU2);
    expect(await told()).toEqual([[4, [P1, P2, P3].sort()]]);
    expect((await updateAll()).status).toBe(200);
    expect(on(P1, 4)).toHaveLength(1);
    expect(await told()).toEqual([]);
  });

  it('a day taken out of the week for everybody and put back is on their watch again: that was never a choice about one runner', async () => {
    turnOn();
    club(FLAT);
    await sendWeek([P1, P2, P3]);
    const thu = week1().filter((w) => w.dayOfWeek === 4).map((w) => w.workoutKey);
    save(SUN, TUE);
    expect((await planWatchChanges(PLAN, undefined, undefined, { detail: true })).removed).toMatchObject([{ key: thu[0], dayOfWeek: 4 }]);
    expect((await post({ batches: [{ workouts: [], athleteIds: [P1, P2, P3], removedKeys: thu }], wholeWeek: false, resend: true })).status).toBe(200);
    expect(on(P1, 4)).toEqual([]);
    save(SUN, TUE, THU);
    expect(await told()).toEqual([[4, [P1, P2, P3].sort()]]);
    expect((await updateAll()).status).toBe(200);
    expect(on(P1, 4)).toHaveLength(1);
    expect(await told()).toEqual([]);
  });

  describe('one of two workouts taken out of the week (`watch_second_workout`)', () => {
    const [AM, PM] = ['day-2-part-1-main', 'day-2-part-2-evening'];
    const both = () => { turnOn(); db.tables.feature_enablements.push({ feature: 'watch_second_workout', scope_type: 'athlete', scope_id: 'coach', enabled: true }); };
    const removed = async () => (await planWatchChanges(PLAN, undefined, undefined, { detail: true, second: true })).removed!.map((r) => [r.key, [...r.athletes].sort()]);
    const start = async () => {
      club({ workouts: [SUN, TUE, TUE_PM, THU] });
      await sendWeek([P1, P2, P3]);
      expect(week1().filter((w) => w.dayOfWeek === 2).map((w) => w.workoutKey)).toEqual([AM, PM]);
    };
    /** The key of the one that stays is its own: as the builder saves a day it did not renumber. */
    const am = (o: object = {}) => ({ ...TUE, ...o, partIndex: 1, partKind: 'main', workoutKey: AM });
    const metres = (id: string) => rowsOf(id, 2)[0].workout_data.workoutSegments[0].workoutSteps[0].endConditionValue;

    it('a later edit of the one that stayed reaches them, and the second put back is missing and then arrives', async () => {
      both(); await start();
      save(SUN, am(), THU);
      expect(await removed()).toEqual([[PM, [P1, P2, P3].sort()]]);
      expect((await takeOff([P1, P2, P3], [PM])).status).toBe(200);
      expect(rowsOf(P1, 2).map((r) => r.workout_key)).toEqual([AM]);
      expect(Object.keys(record().days[P1])).toEqual(['2']);
      expect(await told()).toEqual([]);
      save(SUN, am({ steps: edited.steps }), THU);
      expect(await told()).toEqual([[2, [P1, P2, P3].sort()]]);
      expect((await updateAll()).status).toBe(200);
      expect([metres(P1), metres(P2), metres(P3)]).toEqual([900, 900, 900]);
      save(SUN, edited, TUE_PM, THU);
      expect(await told()).toEqual([[2, [P1, P2, P3].sort()]]);
      expect((await updateAll()).status).toBe(200);
      expect(rowsOf(P1, 2).map((r) => r.workout_key).sort()).toEqual([AM, PM]);
      expect(await told()).toEqual([]);
    });

    it('taken off and the other one edited, in one update', async () => {
      both(); await start();
      save(SUN, am({ steps: edited.steps }), THU);
      const mine = week1().filter((w) => w.dayOfWeek === 2);
      expect((await post({ batches: [{ workouts: mine, athleteIds: [P1], removedKeys: [PM] }], wholeWeek: false, resend: true })).status).toBe(200);
      expect([on(P1, 2).length, metres(P1)]).toEqual([1, 900]);
      save(SUN, am(), THU);
      expect((await updateAll()).status).toBe(200);
      expect(metres(P1)).toBe(1200);
    });

    it('whoever was sent the week without one of the two is still to be without', async () => {
      both();
      club({ workouts: [SUN, TUE, TUE_PM, THU] });
      await without([PM]);
      save(SUN, { ...TUE_PM, partIndex: 2, partKind: 'evening', workoutKey: PM }, THU);
      expect((await takeOff([P1], [AM])).status).toBe(200);
      expect(Object.keys(record().days[P1])).toEqual([AM]);
      save(SUN, TUE, TUE_PM, THU);
      expect((await told()).some(([, who]) => (who as string[]).includes(P1))).toBe(false);
    });

    it.each([
      ['one of two that is back', [SUN, TUE, TUE_PM, THU], [PM]],
      ['a whole day that is back', [SUN, TUE, TUE_PM, THU], ['day-4-part-1-single']],
      ['one that is back, among one that is gone', [SUN, TUE, TUE_PM], ['day-4-part-1-single', PM]],
    ])('an old question: %s: refused with a code, and nothing on any watch changes', async (_n, now, keys) => {
      both(); await start();
      save(...now);
      const was = JSON.stringify([[...g.account], db.tables.workout_deliveries, record()]), calls = g.calls;
      const res = await takeOff([P1, P2, P3], keys);
      expect([res.status, (await res.json()).code]).toEqual([409, 'removed_is_back']);
      expect(g.calls).toBe(calls);
      expect(JSON.stringify([[...g.account], db.tables.workout_deliveries, record()])).toBe(was);
    });

    it('by each runner\'s own pack: back for pack 1 alone, it still comes off pack 2', async () => {
      both(); await start();
      const all = splitIntoGroups({ workouts: [SUN, TUE, TUE_PM, THU] } as never);
      const less = (x: { workouts: Array<{ dayOfWeek: number }> }) => ({ workouts: x.workouts.filter((w) => w.dayOfWeek !== 4) });
      db.tables.weekly_plans.find((p) => p.id === PLAN)!.parsed_workouts = { group1: all.group1, group2: less(all.group2), group3: less(all.group3) };
      expect((await takeOff([P1, P2], ['day-4-part-1-single'])).status).toBe(409);
      expect((await takeOff([P2, P3], ['day-4-part-1-single'])).status).toBe(200);
      expect([on(P1, 4).length, on(P2, 4).length, on(P3, 4).length]).toEqual([1, 0, 0]);
    });

    it('a rest day in its place is not the workout back', async () => {
      both(); await start();
      save(SUN, TUE, TUE_PM, { dayOfWeek: 4, name: 'מנוחה', steps: [] });
      expect((await takeOff([P1], ['day-4-part-1-single'])).status).toBe(200);
      expect(on(P1, 4)).toEqual([]);
    });

    it('the planner takes a workout of the week off one runner: that is its choice, sent and kept as before', async () => {
      both(); await start();
      const mine = week1().filter((w) => w.workoutKey === AM);
      expect((await post({ batches: [{ workouts: mine, athleteIds: [P1], removedKeys: [PM] }], wholeWeek: false, resend: true, notifyLines: {} })).status).toBe(200);
      expect(on(P1, 2)).toHaveLength(1);
      expect(Object.keys(record().days[P1]).sort()).toEqual(['2', PM]);
      expect(await told()).toEqual([]);
    });

    /** The read of the switch fails, thrown or answered with an error; the one before it (`watch_send_preview`) does not. */
    const unread = async (how: 'thrown' | 'answered', send: () => Promise<Response>) => {
      const from = db.client.from;
      let failed = 0;
      db.client.from = (t: string) => {
        const q = from(t);
        if (t !== 'feature_enablements') return q;
        const select = q.select.bind(q);
        q.select = (...a: unknown[]) => {
          const s = select(...a), within = s.in.bind(s);
          s.in = (c: string, v: string[]) => {
            if (!v.includes('watch_second_workout')) return within(c, v);
            failed++;
            if (how === 'thrown') throw new Error('timeout');
            return Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } });
          };
          return s;
        };
        return q;
      };
      try { return { res: await send(), failed }; } finally { db.client.from = from; }
    };
    const all = () => JSON.stringify([[...g.account], db.tables.workout_deliveries, record()]);

    it.each(['thrown', 'answered'] as const)('not read (%s), where the answer decides: nothing is sent or taken off, and asked again it goes', async (how) => {
      both(); await start();
      for (const [now, keys] of [[[SUN, am(), THU], [PM]], [[SUN, TUE, TUE_PM, THU], [PM]], [[SUN, TUE, TUE_PM, THU], ['day-4-part-1-single']]] as const) {
        save(...now);
        const was = all(), calls = g.calls;
        const { res, failed } = await unread(how, () => takeOff([P1, P2, P3], [...keys]));
        expect([failed, res.status, (await res.json()).error]).toEqual([1, 503, 'לא נשלח לאף אחד: לא הצלחנו לקרוא את התוכנית. אפשר לנסות שוב.']);
        expect([g.calls, all()]).toEqual([calls, was]);
      }
      save(SUN, am(), THU);
      expect((await takeOff([P1, P2, P3], [PM])).status).toBe(200);
      expect(Object.keys(record().days[P1])).toEqual(['2']);
    });

    it.each(['thrown', 'answered'] as const)('not read (%s), where on and off do the same: it goes', async (how) => {
      both(); await start();
      save(SUN, TUE, TUE_PM);
      const gone = await unread(how, () => takeOff([P1, P2, P3], ['day-4-part-1-single']));
      expect([gone.failed, gone.res.status, on(P1, 4)]).toEqual([1, 200, []]);
      save(SUN, edited, TUE_PM);
      // Nothing comes off: it is not even asked.
      const edit = await unread(how, () => post({ batches: [{ workouts: week1().filter((w) => w.dayOfWeek === 2), athleteIds: [P1] }], wholeWeek: false, resend: true }));
      expect([edit.failed, edit.res.status, on(P1, 2).length]).toEqual([0, 200, 2]);
    });

    it('off: the answers, the watches and the record are those of the commit before', async () => {
      const answers: unknown[] = [];
      for (const how of ['none', 'preview'] as const) {
        db.tables.workout_deliveries = []; db.tables.app_settings = []; db.tables.weekly_plans = []; db.tables.feature_enablements = []; db.tables.athletes = db.tables.athletes.filter((a) => a.id !== 'coach');
        g.account.clear(); g.next = 1;
        if (how !== 'none') turnOn();
        await start();
        const say = async (keys: string[]) => {
          const res = await takeOff([P1, P2, P3], keys);
          answers.push([how, res.status, ((await res.json()).results ?? []).map((r: { status: string }) => r.status), Object.values(record().days).map((d) => Object.keys(d as object).sort()), [P1, P2, P3].map((id) => watchOf(id).map((x) => [x.date, x.name])), (await told()).map(([d, who]) => [d, (who as string[]).length])]);
        };
        save(SUN, am(), THU); await say([PM]);
        save(SUN, am({ steps: edited.steps }), THU); await updateAll(); await say([PM]);
        save(SUN, TUE, TUE_PM, THU); await say([PM]); await say(['day-4-part-1-single']);
      }
      expect((answers as [string, number][]).every((a) => a[1] === 200)).toBe(true);
      if (process.env.OFF_ANSWER) (await import('node:fs')).writeFileSync(process.env.OFF_ANSWER, JSON.stringify(answers).replaceAll(WEEK, 'W'));
    });
  });

  it('the last workouts of a week come off the watches too, with nothing to send beside them', async () => {
    club(FLAT);
    await sendWeek([P1]);
    const all = week1().map((w) => w.workoutKey);
    save();
    expect((await prepare([P1])).status).toBe(409);
    expect((await post({ batches: [{ workouts: [], athleteIds: [P1], removedKeys: all }], wholeWeek: false, resend: true })).status).toBe(200);
    expect(watchOf(P1)).toEqual([]);
  });

  it('the planner still holds their week and says again what they are to be without: the day goes, as said', async () => {
    club({ workouts: [SUN, TUE, TUE_PM, THU] });
    const pm = week1().filter((w) => w.dayOfWeek === 2)[1].workoutKey;
    await without([pm]);
    save(SUN, edited, TUE_PM, THU);
    const mine = week1().filter((w) => w.dayOfWeek === 2 && w.workoutKey !== pm).map((w) => ({ ...w, originalKey: w.workoutKey }));
    expect((await post({ batches: [{ workouts: mine, athleteIds: [P1], removedKeys: [pm] }], wholeWeek: false, resend: true })).status).toBe(200);
    expect(on(P1, 2)).toEqual(['שלישי']);
    expect(await told()).toEqual([[2, [P2, P3].sort()]]);
  });

  it('a session moved to another day for one runner, then a second one on its old day: not told of, and never there twice', async () => {
    club(FLAT);
    const { batches } = await (await prepare([P2, P3])).json();
    const moved = week1().map((w) => (w.dayOfWeek === 2 ? { ...w, dayOfWeek: 3, originalKey: w.workoutKey } : w));
    await post({ batches: [...batches, { workouts: moved, athleteIds: [P1] }], wholeWeek: true });
    expect(on(P1, 3)).toHaveLength(1);
    expect(await told()).toEqual([]);
    save(SUN, TUE, TUE_PM, THU);
    expect(await told()).toEqual([[2, [P2, P3].sort()]]);
    await updateAll();
    expect([on(P1, 2).length, on(P1, 3).length]).toEqual([0, 1]);
  });

  it('the whole week sent to one other runner: what was left out for this one is still known, and the counts are only of that send', async () => {
    club(FLAT); await without();
    const { batches } = await (await prepare([P2])).json();
    await post({ batches, wholeWeek: true });
    expect(Object.keys(record().runners)).toEqual([P2]);
    expect(record().off).toEqual({ [P1]: ['day-2-part-1-single'] });
    expect(await told()).toEqual([]);
  });

  it('the day given to them after all, by an ordinary send of it: theirs again', async () => {
    club(FLAT); await without();
    await post({ batches: [{ workouts: week1().filter((w) => w.dayOfWeek === 2), athleteIds: [P1] }], wholeWeek: false });
    expect(on(P1, 2)).toHaveLength(1);
    save(SUN, { ...TUE, steps: [step({ ...TUE.steps[0], durationValue: 900 })] }, THU);
    await updateAll();
    expect(on(P1, 2)).toHaveLength(1);
    expect(await told()).toEqual([]);
  });

  it('what was left out could not be read: nothing is sent, and the answer says so', async () => {
    club(FLAT); await without(); save(SUN, TUE, THU2);
    const { batches } = await (await prepare([P1])).json();
    const calls = g.calls, from = db.client.from;
    db.client.from = (t: string) => (t === 'app_settings' ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: new Error('down') }) }) }) } : from(t));
    expect((await post({ batches, wholeWeek: false, resend: true })).status).toBe(503);
    expect(g.calls).toBe(calls);
  });
});

/** The planner's "again" (finding 4): the send as it posts it. */
describe('sent again to one runner from the planner', () => {
  const lines = () => Object.keys(JSON.parse(db.tables.app_settings.find((r) => r.key === 'week_watch_results')!.value)[WEEK].runners).sort();
  it('the record of the week keeps everybody', async () => {
    club(FLAT);
    await sendWeek();
    const { batches } = await (await prepare([P2])).json();
    expect((await post({ batches, wholeWeek: true, resend: true })).status).toBe(200);
    expect(lines()).toEqual([P1, P2, P3].sort());
    expect(db.tables.weekly_plans[0].status).toBe('pushed');
  });
});

describe('packCopies', () => {
  it('is null for what is not a club week with workouts', () => {
    for (const v of [null, undefined, 'x', {}, { workouts: [] }, { sunday: { name: 'x' } }]) expect(packCopies(v)).toBeNull();
  });
  it('pack 1 only, still in the coach\'s notation: each pack reads its own pace off it', () => {
    const c = packCopies({ group1: { workouts: [SUN] } })!;
    expect((['group1', 'group2', 'group3'] as const).map((k) => packWeekForWatch(c, k)[0].steps[0].targetPaceMinPerKm)).toEqual([255, 265, 275]);
  });
});
