import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * GET /api/academy/dispatch now carries `roster` beside the verdicts: per trainee in
 * scope, whether Garmin is linked and how many workouts their OWN plan for the week
 * holds — the input the plans screen needs for "no plan yet" and "never sent".
 * Pinned here: the scope (a coach sees only their own), the individual-plan-only
 * count, and that the credential itself never leaves.
 */

type Row = Record<string, unknown>;
const db: Record<string, Row[]> = { athletes: [], workout_deliveries: [], athlete_activities: [], weekly_plans: [] };

let unread: string | null = null;
/** Only the read by plan id fails, not the one of the week. */
let plansByIdFail = false;

class Query implements PromiseLike<{ data: unknown; error: unknown }> {
  private filters: Array<(r: Row) => boolean> = [];
  private desc: string | null = null;
  private byId = false;
  constructor(private table: string) {}
  select() { return this; }
  or() { return this; }   // runs-only filter (lib/activities/kinds.ts): every fixture row is a run
  eq(c: string, v: unknown) { this.filters.push(r => r[c] === v); return this; }
  in(c: string, v: unknown[]) { if (c === 'id') this.byId = true; this.filters.push(r => v.includes(r[c])); return this; }
  gte(c: string, v: string) { this.filters.push(r => String(r[c]) >= v); return this; }
  lte(c: string, v: string) { this.filters.push(r => String(r[c]) <= v); return this; }
  lt(c: string, v: string) { this.filters.push(r => String(r[c]) < v); return this; }
  order(c: string, o?: { ascending?: boolean }) { if (o?.ascending === false) this.desc = c; return this; }
  async maybeSingle() { return { data: (db[this.table] || []).find(r => this.filters.every(f => f(r))) ?? null, error: null }; }
  range() { return this; }   // a page: every fixture fits in the first one
  then<R1 = { data: unknown; error: unknown }, R2 = never>(
    ok?: ((v: { data: unknown; error: unknown }) => R1 | PromiseLike<R1>) | null,
    bad?: ((e: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    let rows = (db[this.table] || []).filter(r => this.filters.every(f => f(r)));
    if (this.desc) rows = [...rows].sort((a, b) => String(b[this.desc!]).localeCompare(String(a[this.desc!])));
    if (this.table === unread || (plansByIdFail && this.byId && this.table === 'weekly_plans')) return Promise.resolve({ data: null, error: { message: 'down' } }).then(ok, bad);
    return Promise.resolve({ data: rows, error: null }).then(ok, bad);
  }
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => new Query(t) }) }));
vi.mock('@/lib/constants', () => ({ COACH_ID: 'club' }));

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r) }));
vi.mock('@/lib/academy/pairing-server', () => ({ isAcademyManager: (c: { manager?: boolean }) => !!c.manager }));

const { GET } = await import('@/app/api/academy/dispatch/route');
const WEEK = '2026-10-04';
const get = () => GET(new Request(`http://x/api/academy/dispatch?weekStart=${WEEK}`));
const as = (caller: Row) => resolveVerifiedCaller.mockResolvedValue({
  denied: null, caller: { isSuperUser: false, isStaff: true, athleteId: 'coach-1', ...caller },
});

beforeEach(() => {
  unread = null;
  plansByIdFail = false;
  db.athletes = [
    { id: 't1', name: 'Tom', coach_id: 'club', is_academy: true, academy_coach_id: 'coach-1', garmin_auth: 'SECRET' },
    { id: 't2', name: 'Lia', coach_id: 'club', is_academy: true, academy_coach_id: 'coach-1', garmin_auth: null },
    { id: 't3', name: 'Raz', coach_id: 'club', is_academy: true, academy_coach_id: 'coach-2', garmin_auth: 'SECRET' },
    { id: 'r1', name: 'Runner', coach_id: 'club', is_academy: false, academy_coach_id: null, garmin_auth: 'SECRET' },
  ];
  db.workout_deliveries = [{ athlete_id: 't1', workout_date: '2026-10-05', status: 'success', created_at: '2026-10-04T08:00:00Z' }];
  db.athlete_activities = [];
  db.weekly_plans = [
    { athlete_id: 't1', week_start_date: WEEK, created_at: '2026-10-02', parsed_workouts: { workouts: [{}, {}, {}] } },
    { athlete_id: 't1', week_start_date: WEEK, created_at: '2026-10-01', parsed_workouts: { workouts: [{}] } },
    { athlete_id: 't3', week_start_date: WEEK, created_at: '2026-10-02', parsed_workouts: { workouts: [{}, {}] } },
    // The club's shared plan is not a plan anybody built for a trainee.
    { athlete_id: null, week_start_date: WEEK, created_at: '2026-10-02', parsed_workouts: { workouts: [{}, {}, {}, {}] } },
  ];
});

describe('dispatch roster', () => {
  it('a coach gets only their own trainees, with their own newest plan counted', async () => {
    as({});
    const body = await (await get()).json();
    expect(body.roster.map((r: Row) => r.athleteId)).toEqual(['t1', 't2']);
    const t1 = body.roster.find((r: Row) => r.athleteId === 't1');
    const t2 = body.roster.find((r: Row) => r.athleteId === 't2');
    expect(t1).toMatchObject({ hasGarmin: true, planWorkouts: 3 });
    expect(t2).toMatchObject({ hasGarmin: false, planWorkouts: 0 });
  });

  it('counts beside them the workouts a send writes: rest rows have no steps', async () => {
    const run = { dayOfWeek: 1, steps: [{ type: 'run' }] };
    const rest = { dayOfWeek: 2, steps: [] };
    db.weekly_plans = [
      { athlete_id: 't1', week_start_date: WEEK, created_at: '2026-10-02', parsed_workouts: { workouts: [rest, { dayOfWeek: 3 }] } },
      { athlete_id: 't3', week_start_date: WEEK, created_at: '2026-10-02', parsed_workouts: { workouts: [run, rest, run] } },
      { athlete_id: 't3', week_start_date: WEEK, created_at: '2026-10-01', parsed_workouts: { workouts: [run] } },
    ];
    as({ manager: true });
    const { roster } = await (await get()).json();
    expect(roster).toMatchObject([
      { athleteId: 't1', planWorkouts: 2, sendableWorkouts: 0 },
      { athleteId: 't2', planWorkouts: 0, sendableWorkouts: 0 },
      { athleteId: 't3', planWorkouts: 3, sendableWorkouts: 2 },
    ]);
  });

  it('both counts are null when the plans were not read', async () => {
    unread = 'weekly_plans';
    as({});
    const res = await get();
    expect(res.status).toBe(200);
    for (const r of (await res.json()).roster) expect(r).toMatchObject({ planWorkouts: null, sendableWorkouts: null });
  });

  it('the manager gets every trainee, and never the credential', async () => {
    as({ manager: true });
    const res = await get();
    const text = await res.text();
    expect(text).not.toContain('SECRET');
    const body = JSON.parse(text);
    expect(body.roster.map((r: Row) => r.athleteId)).toEqual(['t1', 't2', 't3']);
  });

  it('is still staff-only', async () => {
    as({ isStaff: false });
    expect((await get()).status).toBe(403);
  });
});

describe('days of the own week that never left', () => {
  // Monday 2026-10-05 in Israel; the week is Sunday the 4th to Saturday the 10th.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-05T09:00:00Z'));
    as({});
    db.workout_deliveries = [];
    db.weekly_plans = [plan('own', 't1', '2026-10-02T08:00:00Z', [1, 3, 5]), plan('club', null, '2026-10-01T08:00:00Z', [1, 3])];
  });
  afterEach(() => { vi.useRealTimers(); });

  const steps = [{ type: 'run' }];
  const plan = (id: string, athlete_id: string | null, created_at: string, days: number[], more: Row = {}): Row => ({
    id, athlete_id, week_start_date: WEEK, created_at,
    parsed_workouts: { workouts: [...days.map(dayOfWeek => ({ dayOfWeek, steps })), { dayOfWeek: 6, steps: [] }], ...more },
  });
  const sent = (plan_id: string | null, workout_date: string, status = 'success') =>
    db.workout_deliveries.push({ athlete_id: 't1', plan_id, workout_date, status, created_at: '2026-10-04T08:00:00Z' });
  const t1 = async () => (await (await get()).json()).roster.find((r: Row) => r.athleteId === 't1');

  it('a send that broke in the middle leaves the days after it', async () => {
    sent('own', '2026-10-05'); sent('own', '2026-10-07', 'failed');
    expect(await t1()).toMatchObject({ planWorkouts: 4, sendableWorkouts: 3, unsentDays: ['2026-10-09'], uncheckedDays: [] });
  });

  it("the club's workout on a day is not the own week's", async () => {
    sent('club', '2026-10-05'); sent('own', '2026-10-07'); sent('own', '2026-10-09');
    expect(await t1()).toMatchObject({ unsentDays: ['2026-10-05'] });
  });

  it('a delivery with no plan, or of a plan that is gone, claims nothing', async () => {
    sent(null, '2026-10-05'); sent('gone', '2026-10-07'); sent('own', '2026-10-09');
    expect(await t1()).toMatchObject({ unsentDays: [], uncheckedDays: [] });
  });

  it('a library workout sent to the pack is not a day of the own week that went', async () => {
    db.workout_deliveries.push({ athlete_id: 't1', plan_id: null, workout_key: 'pack:lib:2026-10-05', workout_date: '2026-10-05', status: 'success', created_at: '2026-10-04T08:00:00Z' });
    sent('own', '2026-10-07'); sent('own', '2026-10-09');
    expect(await t1()).toMatchObject({ unsentDays: ['2026-10-05'] });
  });

  it('a day written by hand, a race for one, is not asked about', async () => {
    db.weekly_plans.push(plan('race', 't1', '2026-10-03T08:00:00Z', [5], { manual: true, personalDays: [5] }));
    sent('own', '2026-10-05'); sent('own', '2026-10-07');
    expect(await t1()).toMatchObject({ sendableWorkouts: 3, unsentDays: [], uncheckedDays: [] });
  });

  it('null when the plans of the deliveries were not read, for whom it matters', async () => {
    plansByIdFail = true;
    sent('own', '2026-10-05');
    expect(await t1()).toMatchObject({ unsentDays: ['2026-10-07', '2026-10-09'] });
    sent('club', '2026-10-07');
    expect(await t1()).toMatchObject({ sendableWorkouts: 3, unsentDays: null });
  });

  it('null when the weeks were not read, and empty with no own week', async () => {
    db.weekly_plans = [];
    expect(await t1()).toMatchObject({ unsentDays: [], uncheckedDays: [] });
    unread = 'weekly_plans';
    expect(await t1()).toMatchObject({ unsentDays: null });
  });

  it('a day of two: with the switch, a row for each workout, and the day of the one that never left', async () => {
    as({});
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-04T09:00:00Z') });
    try {
      const run = (dayOfWeek: number, partIndex: number) => ({ dayOfWeek, partIndex, partKind: 'main', name: 'x', steps: [{ type: 'run' }] });
      db.weekly_plans = [{ id: 'p1', athlete_id: 't1', week_start_date: WEEK, created_at: '2026-10-02', parsed_workouts: { workouts: [run(1, 1), run(1, 2), run(2, 1), run(2, 2)] } }];
      const sent = (day: number, part: number, status: string) => ({ athlete_id: 't1', plan_id: 'p1', workout_date: `2026-10-0${4 + day}`, workout_key: `day-${day}-part-${part}-main`, status, created_at: '2026-10-04T08:00:00Z' });
      db.workout_deliveries = [sent(1, 1, 'success'), sent(1, 2, 'failed'), sent(2, 1, 'success')];
      const seen = async () => { const b = await (await get()).json(); return [b.rows.map((r: Row) => [r.date, r.workoutKey, r.state]), b.roster[0].unsentDays]; };
      expect(await seen()).toEqual([[['2026-10-05', undefined, 'on_account'], ['2026-10-06', undefined, 'on_account']], []]);
      db.athletes.push({ id: 'coach-1', role: 'coach', coach_id: 'other' });
      db.feature_enablements = [{ feature: 'watch_second_workout', scope_type: 'athlete', scope_id: 'coach-1', enabled: true }];
      expect(await seen()).toEqual([[['2026-10-05', 'day-1-part-2-main', 'send_failed'], ['2026-10-05', 'day-1-part-1-main', 'on_account'], ['2026-10-06', 'day-2-part-1-main', 'on_account']], ['2026-10-06']]);
      // Each by the name it was sent under; one with none on record, by the name in the week. Not on a day that is one row.
      Object.assign(db.workout_deliveries[0], { workout_name: 'sent as' });
      const named = async () => (await (await get()).json()).rows.map((r: Row) => [r.workoutKey, r.workoutName]);
      expect(await named()).toEqual([['day-1-part-2-main', 'x'], ['day-1-part-1-main', 'sent as'], ['day-2-part-1-main', 'x']]);
      // A record of a key the week does not have: that day is one row again.
      db.workout_deliveries[0].workout_key = 'day-1-part-1-single';
      expect((await seen())[0][0]).toEqual(['2026-10-05', undefined, 'on_account']);
      expect((await named())[0]).toEqual([undefined, undefined]);
    } finally { vi.useRealTimers(); delete db.feature_enablements; }
  });
});

describe('a trainee marked "monitoring only" (lib/watch/monitor-only.ts)', () => {
  const marks = (...on: string[]) => on.map((f) => (f === 'plan_kept_outside' ? { feature: f, scope_type: 'club', scope_id: '*', enabled: true } : { feature: f, scope_type: 'athlete', scope_id: 't1', enabled: true }));
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-04T09:00:00Z') });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    as({});
    const run = (dayOfWeek: number) => ({ dayOfWeek, name: 'x', steps: [{ type: 'run' }] });
    db.weekly_plans = [{ id: 'p1', athlete_id: 't1', week_start_date: WEEK, created_at: '2026-10-02', parsed_workouts: { workouts: [run(1), run(2), run(3)] } }];
    const sent = (day: number, status: string) => ({ athlete_id: 't1', plan_id: 'p1', workout_date: `2026-10-0${4 + day}`, workout_key: `day-${day}-part-1-single`, status, created_at: '2026-10-04T08:00:00Z' });
    db.workout_deliveries = [sent(1, 'success'), sent(2, 'failed')];
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); delete db.feature_enablements; });
  const seen = async () => { const b = await (await get()).json(); return { rows: b.rows.map((r: Row) => [r.date, r.state]), t1: b.roster.find((r: Row) => r.athleteId === 't1'), attention: b.needsAttention.length, unread: b.monitorUnread }; };

  it('is neither failed nor "not sent"; what arrived before the mark is told as it is', async () => {
    const before = await seen();
    expect(before).toMatchObject({ rows: [['2026-10-06', 'send_failed'], ['2026-10-05', 'on_account']], t1: { sendableWorkouts: 3, unsentDays: ['2026-10-07'] }, attention: 1 });
    expect(before.t1).not.toHaveProperty('monitorOnly');
    db.feature_enablements = marks('plan_kept_outside', 'plan_kept_outside_person');
    expect(await seen()).toMatchObject({ rows: [['2026-10-05', 'on_account']], t1: { planWorkouts: 3, sendableWorkouts: 0, unsentDays: [], uncheckedDays: [], monitorOnly: true }, attention: 0 });
    // The switch off: the answer is the very same as with no mark.
    db.feature_enablements = marks('plan_kept_outside_person');
    expect(await seen()).toEqual(before);
  });
  it('not read: the screen is as without marks, and says that it was not checked', async () => {
    (await import('@/lib/watch/monitor-only')).forgetSwitch(); // it was read as off by the tests before
    unread = 'feature_enablements';
    expect(await seen()).toMatchObject({ rows: [['2026-10-06', 'send_failed'], ['2026-10-05', 'on_account']], unread: true });
  });
});
