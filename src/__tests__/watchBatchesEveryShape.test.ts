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
    club(GROUPED, 'draft');
    const res = await post(body);
    expect(res.status).toBe(409);
    expect(g.calls).toBe(0);
    expect(g.notified).toEqual([]);
    expect(db.tables.weekly_plans[0].status).toBe('draft');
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

describe('packCopies', () => {
  it('is null for what is not a club week with workouts', () => {
    for (const v of [null, undefined, 'x', {}, { workouts: [] }, { sunday: { name: 'x' } }]) expect(packCopies(v)).toBeNull();
  });
  it('pack 1 only, still in the coach\'s notation: each pack reads its own pace off it', () => {
    const c = packCopies({ group1: { workouts: [SUN] } })!;
    expect((['group1', 'group2', 'group3'] as const).map((k) => packWeekForWatch(c, k)[0].steps[0].targetPaceMinPerKm)).toEqual([255, 265, 275]);
  });
});
