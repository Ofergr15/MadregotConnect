import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { applyPaceAdjust } from '@/lib/academy/coach-tools';
import { failingReads } from './helpers/failing-reads';

// The pace update reaching the plan: reresolveFuturePlans against a fake table store.

vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: true }) }));
const pushes: Array<{ days: number[]; planId: string | null }> = [];
/** What goes wrong in a test. */
const fail: { push?: boolean; save?: string; readPlans?: boolean; readVersions?: boolean; unclear?: string; partly?: boolean; why?: string; duringPush?: () => void } = {};
vi.mock('@/lib/garmin/push-week', () => ({
  pushWeekToAthlete: async (args: { athlete: { id: string }; plannedWorkouts: ParsedWorkout[]; planId: string | null }) => {
    pushes.push({ days: args.plannedWorkouts.map(w => w.dayOfWeek), planId: args.planId });
    fail.duringPush?.();
    if (fail.push) {
      // As the real send leaves it: what was there is gone, and the day no longer reads 'success'.
      for (const d of db.workout_deliveries) if (d.plan_id === args.planId) d.status = 'failed';
      return { athleteId: args.athlete.id, athleteName: '', status: 'failed', error: fail.why ?? 'garmin' };
    }
    if (fail.unclear) return { athleteId: args.athlete.id, athleteName: '', status: 'success', ranUnclear: [fail.unclear], ...(fail.partly ? { sentDates: [fail.unclear] } : {}) };
    return { athleteId: args.athlete.id, athleteName: '', status: 'success' };
  },
}));

type Row = Record<string, any>;
const db: Record<string, Row[]> = {};

/** A tiny PostgREST-shaped builder over `db`: enough for the reads and writes under test. */
function from(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  let patch: Row | null = null;
  let insert: Row | null = null;
  let order: { col: string; asc: boolean } | null = null;
  let limit: number | null = null;
  let single = false;
  const run = () => {
    const rows = db[table] ?? (db[table] = []);
    if (insert) {
      const row = { id: `id-${rows.length + 1}`, created_at: new Date().toISOString(), ...insert };
      rows.push(row);
      return { data: single ? row : [row], error: null };
    }
    let out = rows.filter(r => filters.every(f => f(r)));
    if (table === 'weekly_plans' && (patch ? out.some(r => r.id === fail.save) : fail.readPlans)) return { data: null, error: { code: '57014', message: 'timeout' } };
    if (table === 'weekly_plan_versions' && fail.readVersions && !patch) return { data: null, error: { code: '57014', message: 'timeout' } };
    if (patch) { out.forEach(r => Object.assign(r, patch)); }
    if (order) out = [...out].sort((a, b) => (a[order!.col] < b[order!.col] ? -1 : 1) * (order!.asc ? 1 : -1));
    if (limit !== null) out = out.slice(0, limit);
    return { data: single ? out[0] ?? null : out, error: null };
  };
  const b: any = {
    select: () => b,
    eq: (c: string, v: unknown) => { filters.push(r => c.split(/->>?/).reduce<any>((o, k) => o?.[k], r) === v); return b; },
    neq: (c: string, v: unknown) => { filters.push(r => r[c] !== v); return b; },
    not: (c: string) => { filters.push(r => r[c] != null); return b; },
    in: (c: string, v: unknown[]) => { filters.push(r => v.includes(r[c])); return b; },
    gte: (c: string, v: string) => { filters.push(r => r[c] >= v); return b; },
    lte: (c: string, v: string) => { filters.push(r => r[c] <= v); return b; },
    order: (col: string, o?: { ascending?: boolean }) => { order = { col, asc: o?.ascending !== false }; return b; },
    range: (a: number, z: number) => { limit = z - a + 1; return b; },
    limit: (n: number) => { limit = n; return b; },
    update: (p: Row) => { patch = p; return b; },
    insert: (p: Row) => { insert = p; return b; },
    single: () => { single = true; return Promise.resolve(run()); },
    maybeSingle: () => { single = true; return Promise.resolve(run()); },
    then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad),
  };
  return b;
}
const supabase = { from } as any;

const T = 268;
const step = (over: Partial<WorkoutStep>): WorkoutStep => ({ order: 1, type: 'active', durationType: 'distance', durationValue: 1000, targetType: 'pace', ...over } as WorkoutStep);
const reps = (sec: number): WorkoutStep => ({
  order: 2, type: 'interval', durationType: 'distance', targetType: 'no_target', repeatCount: 6,
  repeatSteps: [step({ type: 'interval', durationValue: 800, targetPaceMinPerKm: sec - 2, targetPaceMaxPerKm: sec + 2 })],
});
const week = (sec: number): ParsedWorkout[] => [
  { dayOfWeek: 0, name: 'a', steps: [step({ type: 'warmup', durationValue: 2000, targetPaceMinPerKm: 330, targetPaceMaxPerKm: 330 }), reps(sec)] },
  { dayOfWeek: 6, name: 'b', steps: [step({ durationValue: 16000, targetPaceMinPerKm: 325, targetPaceMaxPerKm: 335 })] },
];

beforeEach(() => {
  for (const k of Object.keys(db)) delete db[k];
  pushes.length = 0;
  for (const k of Object.keys(fail)) delete fail[k as keyof typeof fail];
  db.athletes = [{ id: 'a1', name: 'A', garmin_auth: { t: 1 }, is_academy: true, groups: null }];
  db.weekly_plans = [
    // This week: not touched (the update applies from next week).
    { id: 'p0', coach_id: 'COACH', athlete_id: 'a1', week_start_date: '2026-10-04', parsed_workouts: { workouts: week(245) }, created_at: '2026-10-01' },
    // Next week, pushed: the reps move by −7, the long run stays; on-watch days go again.
    { id: 'p1', coach_id: 'COACH', athlete_id: 'a1', week_start_date: '2026-10-11', parsed_workouts: { workouts: week(245) }, created_at: '2026-10-02' },
    // The week after, a draft: re-resolved, not sent.
    { id: 'p2', coach_id: 'COACH', athlete_id: 'a1', week_start_date: '2026-10-18', parsed_workouts: { workouts: week(245) }, created_at: '2026-10-03' },
  ];
  db.workout_deliveries = [
    { plan_id: 'p1', athlete_id: 'a1', workout_date: '2026-10-11', status: 'success' },
    { plan_id: 'p1', athlete_id: 'a1', workout_date: '2026-10-17', status: 'success' },
  ];
});

// The route around it (POST /api/academy/pace-update): the suggestion is given, the decision and the weeks are real.
const tools: { decisions: Row[]; gone?: boolean } = { decisions: [] };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from }) }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({
  ...(await orig() as object), requireTraineeAccess: async () => ({ denied: null, caller: { athleteId: 'c1' } }),
}));
vi.mock('@/lib/academy/loop-notify', async (orig) => ({ ...(await orig() as object), notifyPaceUpdate: async () => { told.push(1); } }));
const told: number[] = [];
const alerted: unknown[] = [];
vi.mock('@/lib/academy/watch-failed-alert', () => ({ alertAcademyWatchFailed: async (p: unknown) => { alerted.push(p); } }));
vi.mock('@/lib/academy/coach-tools-build', () => ({
  buildCoachTools: async () => ({
    stored: true,
    pace: tools.gone ? [] : [{
      athleteId: 'a1', current: { reps: 245 },
      kinds: [{ kind: 'reps', direction: 'faster', moved: 4, sessions: [], hr: 'flat', currentSec: 245, proposedSec: -7, halfSec: -3 }],
    }],
    context: { basis: { a1: { testDate: '2026-09-16', thresholdSec: T } }, decisions: tools.decisions, stored: true },
  }),
}));

vi.mock('@/lib/constants', async (orig) => ({ ...(await orig() as object), COACH_ID: 'COACH' }));

describe('reresolveFuturePlans', () => {
  it('moves the planned reps from next week on, leaves this week and easy alone, re-sends what was on the watch', async () => {
    const { reresolveFuturePlans } = await import('@/lib/academy/coach-tools-server');
    const r = await reresolveFuturePlans(supabase, { athleteId: 'a1', fromWeek: '2026-10-11', thresholdSec: T, target: { reps: -7 }, today: '2026-10-10' });
    expect(r.weeks).toEqual(['2026-10-11', '2026-10-18']);
    const repOf = (id: string) => db.weekly_plans.find(p => p.id === id)!.parsed_workouts.workouts[0].steps[1].repeatSteps[0];
    expect(repOf('p0').targetPaceMinPerKm).toBe(243);
    expect(repOf('p1').targetPaceMinPerKm).toBe(236);
    expect(repOf('p2').targetPaceMinPerKm).toBe(236);
    const long = db.weekly_plans.find(p => p.id === 'p1')!.parsed_workouts.workouts[1].steps[0];
    expect(long.targetPaceMinPerKm).toBe(325);
    // Only the changed session that is on the watch goes again (Sunday), not the long run.
    expect(pushes).toEqual([{ days: [0], planId: 'p1' }]);
  });

  it('is idempotent: the same update twice moves nothing the second time', async () => {
    const { reresolveFuturePlans } = await import('@/lib/academy/coach-tools-server');
    await reresolveFuturePlans(supabase, { athleteId: 'a1', fromWeek: '2026-10-11', thresholdSec: T, target: { reps: -7 }, today: '2026-10-10' });
    const again = await reresolveFuturePlans(supabase, { athleteId: 'a1', fromWeek: '2026-10-11', thresholdSec: T, target: { reps: -7 }, today: '2026-10-10' });
    expect(again.weeks).toEqual([]);
    const rep = db.weekly_plans.find(p => p.id === 'p1')!.parsed_workouts.workouts[0].steps[1].repeatSteps[0];
    expect(rep.targetPaceMinPerKm).toBe(236);
  });
});

describe('reresolveFuturePlans over a week that is a draft now', () => {
  const version = (state: string, more: Row = {}) => ({ id: 'v1', plan_id: 'p1', athlete_id: 'a1', week_start: '2026-10-11', version: 1, state, published_at: '2026-10-02T08:00:00Z', source: {}, body: { workouts: week(245) }, ...more });
  const takenBack = () => version('unpublished', { source: { takenBackAt: '2026-10-05T08:00:00Z' } });
  const run = async (more: object = {}) => {
    const { reresolveFuturePlans } = await import('@/lib/academy/coach-tools-server');
    return reresolveFuturePlans(supabase, { athleteId: 'a1', fromWeek: '2026-10-11', thresholdSec: T, target: { reps: -7 }, today: '2026-10-10', ...more });
  };
  const p1 = () => db.weekly_plans.find(p => p.id === 'p1')!;
  const rep = () => p1().parsed_workouts.workouts[0].steps[1].repeatSteps[0].targetPaceMinPerKm;
  beforeEach(() => { p1().status = 'draft'; });

  it('taken back: it gets the new paces, stays off the phone and the watch, and no version is recorded', async () => {
    db.weekly_plan_versions = [takenBack()];
    const r = await run();
    expect(r).toMatchObject({ weeks: ['2026-10-11', '2026-10-18'], sent: 0, unfinished: [] });
    expect(rep()).toBe(236);
    expect(p1().status).toBe('draft');
    expect(pushes).toEqual([]);
    // The mark of what was taken back goes with the new paces, or the week would pass for a coach's new work (B-04).
    const { storedWeekVersion } = await import('@/lib/plans/week-guard');
    expect(db.weekly_plan_versions).toEqual([version('unpublished', { source: { takenBackAt: '2026-10-05T08:00:00Z', takenBackWeek: storedWeekVersion(p1().parsed_workouts) } })]);
  });

  it('taken back while days were owed to the watch: they are owed no more, and the update ends', async () => {
    db.weekly_plan_versions = [takenBack()];
    await run();
    const onSend = vi.fn();
    const r = await run({ owed: [{ weekStart: '2026-10-11', days: [0] }], onSend });
    expect(r).toMatchObject({ weeks: [], sent: 0, unfinished: [] });
    expect(onSend).not.toHaveBeenCalled();
    expect(pushes).toEqual([]);
    expect(p1().status).toBe('draft');
  });

  it('sent, then edited on the web: still sent', async () => {
    db.weekly_plan_versions = [version('published')];
    expect(await run()).toMatchObject({ sent: 1, unfinished: [] });
    expect(pushes).toEqual([{ days: [0], planId: 'p1' }]);
  });

  it('not known whether it was taken back: nothing is written or sent, and the week is left to finish', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fail.readVersions = true;
    const r = await run();
    expect(r.unfinished).toEqual([{ weekStart: '2026-10-11', days: [0], stage: 'save' }]);
    expect(rep()).toBe(243);
    expect(pushes).toEqual([]);
    vi.restoreAllMocks();
  });
});

describe('POST /api/academy/pace-update with paces the coach set by hand', () => {
  const byHand = (zones: Record<string, number>) => [{
    athleteId: 'a1', kind: 'pace', action: 'zones', basisTestDate: '2026-09-16', weekStart: '2026-10-04', createdAt: '2026-10-05T08:00:00Z', changes: { zones },
  }];
  const approve = async (action = 'apply') => {
    const { POST } = await import('@/app/api/academy/pace-update/route');
    const res = await POST(new Request('http://x/api/academy/pace-update', { method: 'POST', body: JSON.stringify({ athleteId: 'a1', action }) }));
    expect(res.status).toBe(200);
    return res.json();
  };
  const plan = (id: string) => db.weekly_plans.find(p => p.id === id)!.parsed_workouts.workouts as ParsedWorkout[];
  const rep = (id: string) => plan(id)[0].steps[1].repeatSteps![0].targetPaceMinPerKm! + 2; // the band's middle

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-10-10T09:00:00Z'), toFake: ['Date'] });
    tools.decisions = [];
    db.academy_coach_decisions = [];
  });
  afterEach(() => { vi.useRealTimers(); });

  it('a week written at the hand-set pace keeps it, and is not sent to the watch again', async () => {
    const zones = { interval: 240 };
    tools.decisions = byHand(zones);
    db.weekly_plans[1].parsed_workouts = { workouts: week(245).map(w => applyPaceAdjust(w, T, { zones })) };
    const before = plan('p1').map(w => w.steps);
    const r = await approve();
    expect(plan('p1').map(w => w.steps)).toEqual(before);
    expect(plan('p1')[0].paceAdjust).toEqual({ reps: -7, zones });
    expect(pushes).toEqual([]);
    expect(r.sent).toBe(0);
  });

  it('the exact numbers: a step with no zone stored at 3:55 by hand stays at 3:55 when another update is approved', () => {
    const zones = { interval: 240 };
    const stored = applyPaceAdjust(week(245)[0], T, { zones });
    const pace = (w: ParsedWorkout) => { const s = w.steps[1].repeatSteps![0]; return [s.targetPaceMinPerKm, s.targetPaceMaxPerKm]; };
    expect(stored.steps[1].repeatSteps![0].targetZone).toBeUndefined();
    expect(pace(stored)).toEqual([233, 237]);
    const once = applyPaceAdjust(stored, T, { reps: -7, zones });
    expect(pace(once)).toEqual([233, 237]);
    // And the next one, from there.
    expect(pace(applyPaceAdjust(once, T, { reps: -12, zones }))).toEqual([233, 237]);
  });

  it('a week written before the pace was set by hand moves to that pace, not to the suggestion', async () => {
    tools.decisions = byHand({ interval: 240 });
    await approve();
    // The same steps as a week resolved with the hand-set pace from the start.
    const fresh = week(245).map(w => applyPaceAdjust(w, T, { zones: { interval: 240 } }));
    for (const id of ['p1', 'p2']) expect(plan(id).map(w => w.steps)).toEqual(fresh.map(w => w.steps));
    expect(rep('p0')).toBe(245);
    expect(pushes).toEqual([{ days: [0], planId: 'p1' }]);
  });

  it('the same when an earlier suggestion had already moved it out of the zone', async () => {
    tools.decisions = [
      { athleteId: 'a1', kind: 'pace', action: 'apply', basisTestDate: '2026-09-16', weekStart: '2026-10-04', createdAt: '2026-10-01T08:00:00Z', changes: { reps: -15 } },
      ...byHand({ interval: 240 }),
    ];
    db.weekly_plans[1].parsed_workouts = { workouts: week(245).map(w => applyPaceAdjust(w, T, { reps: -15 })) };
    await approve();
    const fresh = week(245).map(w => applyPaceAdjust(w, T, { zones: { interval: 240 } }));
    expect(plan('p1').map(w => w.steps)).toEqual(fresh.map(w => w.steps));
  });

  it('a kind with no hand-set pace still moves beside one that has', async () => {
    tools.decisions = byHand({ easy: 340 });
    await approve();
    expect(rep('p1')).toBe(238);
  });

  it.each(['apply', 'half'])('nothing set by hand: %s writes and sends exactly what it did', async (action) => {
    const by = action === 'apply' ? -7 : -3;
    const expected = week(245);
    for (const s of expected[0].steps[1].repeatSteps!) { s.targetPaceMinPerKm! += by; s.targetPaceMaxPerKm! += by; }
    const r = await approve(action);
    for (const id of ['p1', 'p2']) {
      expect(plan(id).map(w => ({ steps: w.steps, paceAdjust: w.paceAdjust }))).toEqual(expected.map(w => ({ steps: w.steps, paceAdjust: { reps: by } })));
    }
    expect(pushes).toEqual([{ days: [0], planId: 'p1' }]);
    expect(r).toEqual({ ok: true, stored: true, action, changes: { reps: by }, fromWeek: '2026-10-11', weeks: ['2026-10-11', '2026-10-18'], sent: 1 });
  });
});

describe('POST /api/academy/pace-update that does not get to the end', () => {
  const T0 = '2026-10-10T09:00:00Z';
  const ask = async (action = 'apply') => {
    // What the route reads back of the decisions so far (coach-tools-build.ts).
    tools.decisions = (db.academy_coach_decisions ?? []).map(d => ({
      athleteId: d.athlete_id, kind: d.kind, action: d.action, basisTestDate: d.basis_test_date, weekStart: d.week_start, changes: d.changes, createdAt: d.created_at,
    }));
    const { POST } = await import('@/app/api/academy/pace-update/route');
    const res = await POST(new Request('http://x/api/academy/pace-update', { method: 'POST', body: JSON.stringify({ athleteId: 'a1', action }) }));
    return { status: res.status, body: await res.json() };
  };
  const rep = (id: string) => db.weekly_plans.find(p => p.id === id)!.parsed_workouts.workouts[0].steps[1].repeatSteps[0].targetPaceMinPerKm + 2;
  const work = () => db.academy_coach_decisions[0].evidence.work;

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date(T0), toFake: ['Date'] });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    db.academy_coach_decisions = [];
    told.length = 0;
    tools.gone = false;
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('a day left as it is on the watch is said, and is not counted as sent', async () => {
    fail.unclear = '2026-10-11';
    const said = '11.10: כבר בוצע אימון ביום הזה';
    const done = await ask();
    expect(done).toMatchObject({ status: 200, body: { ok: true, sent: 0, oldStays: true, code: 'ran-unclear', days: ['2026-10-11'], message: expect.stringContaining(said) } });
  });

  it('a day where another workout went is sent, and is said', async () => {
    fail.unclear = '2026-10-11'; fail.partly = true;
    try {
      const { body } = await ask();
      expect(body).toMatchObject({ ok: true, oldStays: true, code: 'ran-unclear', days: ['2026-10-11'], unclearDays: [], message: expect.stringContaining('אחד מאימוני היום לא נשלח') });
      expect(body.sent).toBeGreaterThan(0);
    } finally { fail.partly = false; }
  });

  it('the same beside a week that was not saved: in the words', async () => {
    fail.unclear = '2026-10-11'; fail.save = 'p2';
    const { status, body } = await ask();
    expect([status, body.sent]).toEqual([422, 0]);
    expect(body.message).toMatch(/שבוע אחד.*11\.10: כבר בוצע אימון/);
  });

  it('a week that could not be saved is said, and the same button finishes it', async () => {
    fail.save = 'p2';
    const first = await ask();
    expect(first.status).toBe(422);
    expect(first.body).toMatchObject({ ok: false, stored: true, error: 'unfinished', weeks: ['2026-10-11'], failed: 1 });
    expect(first.body.message).toContain('שבוע אחד');
    expect([rep('p1'), rep('p2')]).toEqual([238, 245]);
    expect(told).toEqual([]);

    // The suggestion itself may be gone by now: that is no reason to leave it half done.
    delete fail.save; tools.gone = true;
    const second = await ask();
    expect(second).toEqual({ status: 200, body: { ok: true, stored: true, action: 'apply', changes: { reps: -7 }, fromWeek: '2026-10-11', weeks: ['2026-10-18'], sent: 0 } });
    expect([rep('p1'), rep('p2')]).toEqual([238, 238]);
    expect(db.academy_coach_decisions).toHaveLength(1);
    expect(work()).toBeUndefined();
    expect(told).toEqual([1]);
    expect(pushes).toHaveLength(1);
  });

  it('a watch that was not reached is sent to again, though the plan is already right', async () => {
    fail.push = true;
    alerted.length = 0;
    const first = await ask();
    expect(first.status).toBe(422);
    expect(first.body).toMatchObject({ error: 'unfinished', weeks: ['2026-10-11', '2026-10-18'], sent: 0, failed: 1 });
    expect(first.body.message).toContain('לשעון');
    expect(work().owed).toEqual([{ weekStart: '2026-10-11', days: [0] }]);
    // The plan has the new paces, so the trainee is told, once.
    expect(told).toEqual([1]);
    expect(alerted).toEqual([{ about: expect.any(String), failed: 1, total: 1 }]); // F-13

    delete fail.push;
    expect(await ask()).toMatchObject({ status: 200, body: { ok: true, sent: 1 } });
    expect(pushes).toEqual([{ days: [0], planId: 'p1' }, { days: [0], planId: 'p1' }]);
    expect(rep('p1')).toBe(238);
    expect(told).toEqual([1]);
    expect(work()).toBeUndefined();
  });

  it('only the watch is left: "not now" closes it, the plan keeps the new paces and nothing more is sent', async () => {
    fail.push = true;
    expect((await ask()).status).toBe(422);
    // The other size of the same change still waits for it.
    expect((await ask('half')).status).toBe(422);
    expect(await ask('snooze')).toEqual({ status: 200, body: { ok: true, stored: true, action: 'snooze' } });
    expect(work()).toBeUndefined();
    expect(db.academy_coach_decisions.map(d => d.action)).toEqual(['apply', 'snooze']);
    expect(rep('p1')).toBe(238);
    expect(pushes).toHaveLength(1);
    expect(told).toEqual([1]);
  });

  it('the watch sign-in expired: the words say to connect it again, and not that sending again is enough', async () => {
    fail.push = true; fail.why = 'Request failed with status code 401';
    expect((await ask()).body.message).toMatch(/החיבור ל-Garmin פג.*אחרי החיבור/);
    delete fail.why;
    expect((await ask()).body.message).toContain('אישור נוסף ישלח שוב');
  });

  it('"not now" while the send is running does not close it', async () => {
    let row = '';
    fail.duringPush = () => { row = JSON.stringify(db.academy_coach_decisions[0]); };
    await ask();
    db.academy_coach_decisions[0] = JSON.parse(row);
    db.academy_coach_decisions[0].evidence.work.told = true;
    const r = await ask('snooze');
    expect(r.status).toBe(422);
    expect(db.academy_coach_decisions).toHaveLength(1);
    delete fail.duringPush;
  });

  it('a call that stopped in the middle: running for a while, then it can be finished', async () => {
    let row = '';
    fail.duringPush = () => { row = JSON.stringify(db.academy_coach_decisions[0]); };
    fail.save = 'p2';
    await ask();
    db.academy_coach_decisions[0] = JSON.parse(row); // as it stood when the call died
    expect(work()).toMatchObject({ state: 'running', owed: [{ weekStart: '2026-10-11', days: [0] }] });
    delete fail.save; delete fail.duringPush;

    vi.setSystemTime(new Date('2026-10-10T09:01:00Z'));
    const early = await ask();
    expect(early.status).toBe(422);
    expect(early.body.message).toContain('עוד רץ');
    expect(rep('p2')).toBe(245);

    vi.setSystemTime(new Date('2026-10-10T09:05:00Z'));
    expect((await ask()).status).toBe(200);
    expect([rep('p1'), rep('p2')]).toEqual([238, 238]);
  });

  it('the plan could not be read: nothing is said to be updated', async () => {
    fail.readPlans = true;
    const first = await ask();
    expect(first.status).toBe(422);
    expect(first.body).toMatchObject({ error: 'unfinished', weeks: [], sent: 0 });
    expect(first.body).not.toHaveProperty('failed');
    delete fail.readPlans;
    expect((await ask()).body.weeks).toEqual(['2026-10-11', '2026-10-18']);
  });

  it.each(['half', 'snooze'])('%s does not take the place of an update that is not finished', async (other) => {
    fail.save = 'p2';
    await ask();
    delete fail.save;
    const r = await ask(other);
    expect(r.status).toBe(422);
    expect(r.body.message).toContain('כל השינוי');
    expect(db.academy_coach_decisions).toHaveLength(1);
    expect(rep('p2')).toBe(245);
  });

  it('two calls to finish it: one does', async () => {
    fail.save = 'p2';
    await ask();
    delete fail.save;
    vi.setSystemTime(new Date('2026-10-10T09:10:00Z'));
    const both = await Promise.all([ask(), ask()]);
    expect(both.map(r => r.status).sort()).toEqual([200, 422]);
    expect(rep('p2')).toBe(238);
  });

  it('finished days later: a week that began keeps its paces, and the watch still gets what it is owed', async () => {
    fail.push = true; fail.save = 'p2';
    db.workout_deliveries[0].workout_date = '2026-10-14';
    db.weekly_plans[1].parsed_workouts.workouts[0].dayOfWeek = 3;
    await ask();
    delete fail.push; delete fail.save;
    vi.setSystemTime(new Date('2026-10-13T09:00:00Z'));
    expect((await ask()).status).toBe(200);
    expect(rep('p2')).toBe(238);
    expect(pushes.at(-1)).toEqual({ days: [3], planId: 'p1' });
  });

  it('a decision that went well is recorded as it always was', async () => {
    await ask();
    const d = db.academy_coach_decisions[0];
    expect(Object.keys(d.evidence).sort()).toEqual(['direction', 'kinds', 'moved', 'of']);
    tools.gone = true;
    expect((await ask()).status).toBe(409);
  });
});

describe('loadNotes', () => {
  it.each(['workout_feedback', 'workout_feedback_messages'])('%s not read: an error, not a trainee who wrote nothing', async (table) => {
    const { loadNotes } = await import('@/lib/academy/coach-tools-server');
    const at = '2026-12-10T08:00:00Z';
    await expect(loadNotes(supabase, ['n1'], at)).resolves.toEqual({ n1: [] });
    await expect(loadNotes(failingReads(supabase, (t) => t === table), ['n1'], at)).rejects.toMatchObject({ code: '57014' });
  });
});

describe('each pace update counts from its own week', () => {
  const TEST = '2026-09-16';
  const decision = (over: Row): Row => ({ athlete_id: 'a1', kind: 'pace', action: 'apply', basis_test_date: TEST, ...over });
  const first = decision({ week_start: '2026-10-04', created_at: '2026-09-30T08:00:00Z', changes: { reps: -7 } });
  const second = decision({ action: 'half', week_start: '2026-10-11', created_at: '2026-10-08T08:00:00Z', changes: { reps: -3 } });
  const zones = decision({ action: 'zones', week_start: '2026-09-27', created_at: '2026-09-28T08:00:00Z', changes: { zones: { tempo: 262 } } });
  const inWeek = async (rows: Row[], weekStart: string) => {
    db.academy_tests = [{ athlete_id: 'a1', test_date: TEST, protocol: '30min', duration_sec: 1800, distance_m: 6716, excluded_reason: null, status: 'approved' }];
    db.academy_coach_decisions = rows;
    const { loadPaceAdjusts } = await import('@/lib/academy/coach-tools-server');
    return (await loadPaceAdjusts(supabase, ['a1'], weekStart)).a1;
  };

  it('a second update, from next week, does not take the first one out of this week', async () => {
    expect(await inWeek([first, second], '2026-10-04')).toEqual({ reps: -7 });
    expect(await inWeek([first, second], '2026-10-11')).toEqual({ reps: -10 });
    expect(await inWeek([first, second], '2026-09-27')).toEqual({});
  });

  it('with paces set by hand, an update from next week does not move this week', async () => {
    expect(await inWeek([zones, second], '2026-10-04')).toEqual({ zones: { tempo: 262 } });
    expect(await inWeek([zones, second], '2026-10-11')).toEqual({ reps: -3, zones: { tempo: 262 } });
  });

  it("the trainee's own paces page follows the same rule", async () => {
    await inWeek([first, second], '2026-10-04');
    const { loadPaceUpdateCard } = await import('@/lib/academy/coach-tools-server');
    expect((await loadPaceUpdateCard(supabase, 'a1', '2026-10-09')).adjust).toEqual({ reps: -7 });
    expect((await loadPaceUpdateCard(supabase, 'a1', '2026-10-11')).adjust).toEqual({ reps: -10 });
    db.academy_coach_decisions = [zones, second];
    expect((await loadPaceUpdateCard(supabase, 'a1', '2026-10-09')).adjust).toEqual({ zones: { tempo: 262 } });
  });

  it('one update, hand-set paces alone, or neither: as before', async () => {
    expect(await inWeek([], '2026-10-04')).toEqual({});
    expect(await inWeek([second], '2026-10-04')).toEqual({});
    expect(await inWeek([second], '2026-10-11')).toEqual({ reps: -3 });
    expect(await inWeek([zones], '2026-10-04')).toEqual({ zones: { tempo: 262 } });
    expect(await inWeek([zones], '2026-09-20')).toEqual({});
  });
});
