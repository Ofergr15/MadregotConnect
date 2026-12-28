import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaceGroupsUnclearError } from '@/lib/plans/pace-group';
import type { ParsedWorkout } from '@/lib/ai/types';
import { BAND_PACE_NOTE, bandThresholdSec, decideRecipients, hasWorkoutOn, mergeDay, withBandNote } from '@/lib/academy/day-send';
import { effortFromPace, effortFromZone, toLibrarySteps, type BookStep } from '@/lib/academy/book-steps';
import { resolveLibraryWorkout } from '@/lib/academy/library';
import { withPacedFor } from '@/lib/academy/paced-for';
import { applyPaceAdjust } from '@/lib/academy/coach-tools';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { mainPace } from '@/components/academy/book/DayPlanner';

// ── The pure half ─────────────────────────────────────────────────────────────────────

describe('decideRecipients', () => {
  const base = { isPrimary: false, thresholdSec: 270, hasWorkoutThatDay: false, isAcademy: true, active: true };

  it('sends to a tested trainee with a free day', () => {
    expect(decideRecipients([{ ...base, id: 'a' }])).toEqual([{ id: 'a', action: 'send', thresholdSec: 270, basis: 'test' }]);
  });

  it('without a test, prices from the band — and only skips with no band either', () => {
    expect(decideRecipients([{ ...base, id: 'a', thresholdSec: null, fallbackThresholdSec: 209 }]))
      .toEqual([{ id: 'a', action: 'send', thresholdSec: 209, basis: 'band' }]);
    // A test always wins over the band.
    expect(decideRecipients([{ ...base, id: 'a', fallbackThresholdSec: 209 }])[0]).toMatchObject({ thresholdSec: 270, basis: 'test' });
    expect(decideRecipients([{ ...base, id: 'a', thresholdSec: null }])).toEqual([{ id: 'a', action: 'skip', reason: 'no-test' }]);
    expect(decideRecipients([{ ...base, id: 'a', thresholdSec: null, fallbackThresholdSec: null }])).toEqual([{ id: 'a', action: 'skip', reason: 'no-test' }]);
  });

  it("a band's pace is only the one it has — never guessed — and the session says it is band-priced once", () => {
    expect([bandThresholdSec({ thresholdPaceSec: 270 }), bandThresholdSec({ marathonGoal: '2:59' } as never), bandThresholdSec({ thresholdPaceSec: 0 }), bandThresholdSec(null)]).toEqual([270, null, null, null]);
    expect(withBandNote(null)).toBe(BAND_PACE_NOTE);
    expect(withBandNote('קל')).toBe(`${BAND_PACE_NOTE}\nקל`);
    expect(withBandNote(withBandNote('קל'))).toBe(`${BAND_PACE_NOTE}\nקל`);
  });

  it('skips someone who already has a workout that day — unless they are the one being planned', () => {
    expect(decideRecipients([{ ...base, id: 'a', hasWorkoutThatDay: true }])[0]).toMatchObject({ action: 'skip', reason: 'has-workout' });
    expect(decideRecipients([{ ...base, id: 'a', hasWorkoutThatDay: true, isPrimary: true }])[0]).toMatchObject({ action: 'send' });
  });

  it('skips anyone outside the academy', () => {
    expect(decideRecipients([{ ...base, id: 'a', isAcademy: false }])[0]).toMatchObject({ action: 'skip', reason: 'not-academy' });
  });
});

describe('mergeDay', () => {
  const w = (day: number, name: string, extra: Partial<ParsedWorkout> = {}): ParsedWorkout => ({
    dayOfWeek: day, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'no_target' }], ...extra,
  });

  it('replaces every part on the day and keeps the rest of the week', () => {
    const week = [w(4, 'thu'), w(2, 'tue am', { partIndex: 1, partCount: 2 }), w(2, 'tue pm', { partIndex: 2, partCount: 2 }), w(0, 'sun')];
    const merged = mergeDay(week, w(2, 'new', { partIndex: 2, workoutKey: 'old-key' }));
    expect(merged.map(x => x.name)).toEqual(['sun', 'new', 'thu']);
    expect(merged[1].partIndex).toBeUndefined();
    expect(merged[1].workoutKey).toBeUndefined();
  });

  it('knows when a day is taken', () => {
    expect(hasWorkoutOn([w(2, 'x')], 2)).toBe(true);
    expect(hasWorkoutOn([w(2, 'x')], 3)).toBe(false);
    expect(hasWorkoutOn([{ ...w(2, 'x'), steps: [] }], 2)).toBe(false);
  });
});

// ── The route ─────────────────────────────────────────────────────────────────────────

const access = vi.fn();
vi.mock('@/lib/academy/pairing-server', () => ({
  requireTraineeAccess: (_req: Request, id: string) => access(id),
  visibleTraineeIds: async () => null,
}));

const state = {
  trainees: [] as Array<{ id: string; name: string; isAcademy: boolean; active: boolean; bandNumber: number | null; bandThresholdSec?: number | null; hasGarmin: boolean }>,
  thresholds: {} as Record<string, number | null>,
  weeks: {} as Record<string, { planId: string | null; workouts: ParsedWorkout[] }>,
  /** The senior week a trainee with no row of their own is following (launch BL7). */
  senior: [] as ParsedWorkout[],
  /** The database's answer to the week read, when it is an error: then the real reader runs on it. */
  weekError: null as { code: string } | null,
  /** The same, for one of GET's other reads. */
  unread: null as { read: 'trainees' | 'thresholds' | 'club'; code: string } | null,
  /** The club's stored week, and each pack's reference threshold. */
  club: null as unknown,
  refs: { 1: 203, 2: 209, 3: 223 } as Record<number, number>,
  refsError: false,
  /** The packs' goals don't say who is pack 1: no references by goal. */
  packsUnclear: false,
  /** The same, for the senior week. */
  seniorError: null as { code: string } | null,
  /** What the route asked of the senior week's reader. */
  seniorAsked: [] as unknown[],
};
const erring = (error: { code: string }) => {
  const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error }).then(ok) };
  for (const m of ['select', 'eq', 'in', 'is', 'order', 'limit', 'range']) q[m] = () => q;
  q.maybeSingle = async () => ({ data: null, error });
  return { from: () => q };
};
const planSaved = vi.fn(async () => {});
const lines: Array<{ athleteId: string; onlyUpdate?: boolean }> = [];
vi.mock('@/lib/stream/server', () => ({ getStreamServerClient: () => ({}) }));
vi.mock('@/lib/academy/thread-server', async (o) => ({
  ...(await o<typeof import('@/lib/academy/thread-server')>()),
  postAcademyDayWorkout: async (_s: unknown, _db: unknown, line: { athleteId: string; onlyUpdate?: boolean }) => { lines.push(line); },
}));
vi.mock('@/lib/academy/loop-notify', () => ({ notifyPlanSaved: (...a: unknown[]) => planSaved(...(a as [])) }));
vi.mock('@/lib/academy/book-server', async (orig) => ({
  loadTrainees: async (_s: unknown, ids: string[], opts?: { orThrow?: boolean }) => state.unread?.read === 'trainees'
    ? (await orig<typeof import('@/lib/academy/book-server')>()).loadTrainees(erring(state.unread) as never, ids, opts)
    : state.trainees.filter(t => ids.includes(t.id)),
  loadThresholds: async (_s: unknown, ids: string[]) => Object.fromEntries(ids.map(id => [id, state.thresholds[id] ?? null])),
  loadThresholdSources: async (_s: unknown, ids: string[], opts?: { orThrow?: boolean }) => state.unread?.read === 'thresholds'
    ? (await orig<typeof import('@/lib/academy/book-server')>()).loadThresholdSources(erring(state.unread) as never, ids, opts)
    : Object.fromEntries(ids.map(id => [id, state.thresholds[id] != null ? { sec: state.thresholds[id], source: 'test' } : null])),
  loadTraineeWeeks: async (_s: unknown, ids: string[], week: string, opts?: { orThrow?: boolean }) => state.weekError
    ? (await orig<typeof import('@/lib/academy/book-server')>()).loadTraineeWeeks(erring(state.weekError) as never, ids, week, opts)
    : Object.fromEntries(ids.map(id => [id, state.weeks[id] ?? { planId: null, workouts: [] }])),
  loadClubWeek: async (_s: unknown, week: string, opts?: { orThrow?: boolean }) => state.unread?.read === 'club'
    ? (await orig<typeof import('@/lib/academy/book-server')>()).loadClubWeek(erring(state.unread) as never, week, opts)
    : state.club,
  loadPackReferences: async () => {
    if (state.refsError) throw { code: '57014' };
    return state.packsUnclear ? null : state.refs;
  },
  allAcademyTraineeIds: async () => state.trainees.map(t => t.id),
  loadSeniorSeed: async (_s: unknown, id: string, week: string, sec: number | null, opts?: { orThrow?: boolean; clearPacks?: boolean }) => {
    state.seniorAsked.push(opts);
    if (state.seniorError) return (await orig<typeof import('@/lib/academy/book-server')>()).loadSeniorSeed(erring(state.seniorError) as never, id, week, sec, opts);
    if (state.packsUnclear && opts?.clearPacks) throw new PaceGroupsUnclearError();
    return state.senior;
  },
}));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: true }) }));
// The trainees here chose to hear it; the rule itself is in paceAlertsPerson.test.ts.
vi.mock('@/lib/academy/pace-alerts', () => ({ paceAlertsFor: async (a: { is_academy?: boolean | null }) => !!a.is_academy }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));

const alerted = vi.fn();
vi.mock('@/lib/academy/watch-failed-alert', () => ({ alertAcademyWatchFailed: async (p: { failed: number }) => { if (p.failed) alerted(p); } }));
let busy = false;
let monitorOnly = false;
let raceDay = false;
let unclear = false;
/** The last workout of the day is taken for one that was already run. */
let heldLast = false;
let onRecord: Row[] = [];
let recordError: { code: string } | null = null;
let raceDayOf: string | null = null;
const raceDate = '2026-10-13';
/** Runs while a workout is being sent. */
let duringPush = () => {};
const pushes: Array<{ athleteId: string; workouts: ParsedWorkout[]; planId: string | null; paceTarget: boolean; notify?: boolean }> = [];
let fails = false;
let previewIsOn = false;
vi.mock('@/lib/watch/send-preview-server', async (orig) => ({ ...(await orig<object>()), previewOn: async () => previewIsOn }));
vi.mock('@/lib/garmin/push-week', () => ({
  deliveredRaceDays: async (_db: unknown, id: string) => new Set(raceDayOf === id ? [raceDate] : []),
  pushWeekToAthlete: async (args: { athlete: { id: string }; plannedWorkouts: ParsedWorkout[]; planId: string | null; paceTarget: boolean; notify?: boolean }) => {
    pushes.push({ athleteId: args.athlete.id, workouts: args.plannedWorkouts, planId: args.planId, paceTarget: args.paceTarget, notify: args.notify });
    duringPush();
    if (monitorOnly) return { athleteId: args.athlete.id, athleteName: '', status: 'failed', error: 'לא נשלח לשעון: מעקב בלבד', monitorOnly: true };
    if (busy) return { athleteId: args.athlete.id, athleteName: '', status: 'failed', error: 'send-running: x', busy: true };
    if (unclear) return { athleteId: args.athlete.id, athleteName: '', status: 'success', workoutIds: [], nothingSent: true, behind: true, ranUnclear: [raceDate] };
    if (raceDay) return { athleteId: args.athlete.id, athleteName: '', status: 'success', workoutIds: [], nothingSent: true };
    if (fails) return { athleteId: args.athlete.id, athleteName: '', status: 'failed', error: 'garmin' };
    if (heldLast) return { athleteId: args.athlete.id, athleteName: '', status: 'success', workoutIds: ['1'], sentDates: [raceDate], ranUnclear: [raceDate], heldKeys: [args.plannedWorkouts[args.plannedWorkouts.length - 1].workoutKey] };
    return { athleteId: args.athlete.id, athleteName: '', status: 'success' };
  },
}));

type Row = Record<string, any>;
const tables: { decisions: { data: Row[] | null; error: unknown }; tests: Row[] } = { decisions: { data: [], error: null }, tests: [] };
const writes: Array<{ table: string; op: string; row: Row; id?: unknown }> = [];
const tokens: Row[] = [];
let tokensError: { code: string } | null = null;
let switches: Row[] = [];
/** The stored row as the write itself reads it. */
let rowNow: Row[] = [];
function query(table: string) {
  let op = 'select';
  let row: Row = {};
  let id: unknown;
  const q: any = {
    select: () => q, in: () => q, eq: (_c: string, v: unknown) => { id = v; return q; }, is: () => q, order: () => q, range: () => q,
    insert: (r: Row) => { op = 'insert'; row = r; return q; },
    update: (r: Row) => { op = 'update'; row = r; return q; },
    single: async () => {
      writes.push({ table, op, row, id });
      return { data: { id: op === 'insert' ? `new-${writes.length}` : id }, error: null };
    },
    maybeSingle: async () => ({ data: table === 'academy_workout_library' ? { use_count: 3 } : table === 'athletes' && switches.length ? { id: 'coach', role: 'coach' } : null, error: null }),
    then: (ok: (v: unknown) => unknown) => {
      if (op !== 'select') writes.push({ table, op, row, id });
      const answer = table === 'workout_deliveries' && op === 'select' ? { data: recordError ? null : onRecord, error: recordError } : table === 'feature_enablements' ? { data: switches, error: null } : table === 'weekly_plans' && op === 'select' ? { data: rowNow, error: null } : table === 'athletes' && op === 'select' ? { data: tokensError ? null : tokens, error: tokensError }
        // The coach tools' reads (migration 141 and the tests it is keyed to).
        : table === 'academy_coach_decisions' ? tables.decisions
          : table === 'academy_tests' && op === 'select' ? { data: tables.tests, error: null }
            : { data: [], error: null };
      return Promise.resolve(answer).then(ok);
    },
  };
  return q;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => query(t) }) }));

const { GET, POST } = await import('@/app/api/academy/day-plan/route');

const model: BookStep[] = [
  { kind: 'run', role: 'warmup', length: { measure: 'distance', value: 2000 }, effort: effortFromZone('easy') },
  { kind: 'reps', count: 5, work: { measure: 'distance', value: 1000 }, effort: effortFromPace(245, 270), rest: { length: { measure: 'time', value: 120 }, mode: 'jog' } },
];

function post(body: unknown) {
  return POST(new Request('http://x/api/academy/day-plan', { method: 'POST', body: JSON.stringify(body) }));
}

describe('POST /api/academy/day-plan', () => {
  beforeEach(() => {
    writes.length = 0;
    pushes.length = 0;
    busy = false;
    raceDay = false;
    duringPush = () => {};
    fails = false;
    alerted.mockClear();
    tokens.length = 0;
    tokensError = null;
    access.mockImplementation(async () => ({ denied: null, caller: { athleteId: 'coach', isSuperUser: false }, pair: null }));
    state.trainees = [
      { id: 'shahar', name: 'Shahar', isAcademy: true, active: true, bandNumber: 4, hasGarmin: true },
      { id: 'yoav', name: 'Yoav', isAcademy: true, active: true, bandNumber: 5, hasGarmin: false },
      { id: 'alon', name: 'Alon', isAcademy: true, active: true, bandNumber: 5, hasGarmin: true },
      // Band 6 has its own threshold set; band 4 (Gil) has only a marathon goal.
      { id: 'noa', name: 'Noa', isAcademy: true, active: true, bandNumber: 6, bandThresholdSec: 290, hasGarmin: true },
      { id: 'gil', name: 'Gil', isAcademy: true, active: true, bandNumber: 4, bandThresholdSec: null, hasGarmin: true },
    ];
    state.thresholds = { shahar: 270, yoav: 300, alon: 280, noa: null, gil: null };
    state.weeks = {
      shahar: { planId: 'plan-s', workouts: [{ dayOfWeek: 0, name: 'sun', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }] }] },
      alon: { planId: 'plan-a', workouts: [{ dayOfWeek: 2, name: 'his', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }] }] },
    };
    tokens.push({ id: 'shahar', garmin_auth: { token: 'x' }, is_academy: true });
    // No watch here, and also in a pack: a first workout starts from the club's week.
    for (const id of ['yoav', 'noa']) tokens.push({ id, garmin_auth: null, is_academy: true, group_id: 'pack-1' });
    tables.decisions = { data: [], error: null };
    tables.tests = [];
    state.senior = [];
    state.weekError = null;
    state.unread = null;
    state.seniorError = null;
    state.seniorAsked = [];
    state.club = null;
    state.refs = { 1: 203, 2: 209, 3: 223 };
    state.refsError = false;
    state.packsUnclear = false;
    planSaved.mockClear();
    lines.length = 0;
  });

  describe('a quiet send', () => {
    const send = (extra: object) => post({ date: '2026-10-13', recipients: ['shahar', 'yoav'], workout: { name: 'x', steps: toLibrarySteps(model) }, ...extra });

    it('saves and sends the same, and tells nobody', async () => {
      const loud = await (await send({})).json();
      expect(planSaved).toHaveBeenCalled();
      expect(pushes.map((p) => p.notify)).toEqual([true]);
      expect(lines.map((l) => [l.athleteId, l.onlyUpdate])).toEqual(expect.arrayContaining([['shahar', false], ['yoav', false]]));
      planSaved.mockClear(); pushes.length = 0; lines.length = 0;
      const quiet = await (await send({ notifyAthletes: false })).json();
      expect(quiet.results).toEqual(loud.results);
      expect(planSaved).not.toHaveBeenCalled();
      expect(pushes.map((p) => p.notify)).toEqual([false]);
      expect(lines.map((l) => l.onlyUpdate)).toEqual(lines.map(() => true));
    });

    it('tells nobody when the watch refused or is busy either', async () => {
      busy = true;
      try { await send({ notifyAthletes: false }); } finally { busy = false; }
      expect(planSaved).not.toHaveBeenCalled();
    });

    it('true or null is as today; anything that is not a boolean is refused with nothing written', async () => {
      for (const notifyAthletes of [true, null]) await send({ notifyAthletes });
      expect(pushes.map((p) => p.notify)).toEqual([true, true]);
      writes.length = 0; pushes.length = 0;
      const res = await send({ notifyAthletes: 'false' });
      expect([res.status, (await res.json()).reason]).toEqual([400, 'bad-notify']);
      expect([writes, pushes]).toEqual([[], []]);
    });

    it('GET says the choice is read here', async () => {
      const got = await (await GET(new Request('http://x/api/academy/day-plan?athleteId=alon&date=2026-10-13'))).json();
      expect(got.takesQuiet).toBe(true);
    });

    it('the thread: only the line this day already has is edited, and none is added', async () => {
      const { postAcademyDayWorkout } = await vi.importActual<typeof import('@/lib/academy/thread-server')>('@/lib/academy/thread-server');
      const has = { updateMessage: vi.fn(async () => ({})) };
      const line = { athleteId: 'shahar', authorStreamId: 'coach', date: '2026-10-13', text: 'x', onlyUpdate: true };
      expect(await postAcademyDayWorkout(has as never, {} as never, line)).toEqual({ posted: true, updated: true });
      expect(has.updateMessage).toHaveBeenCalledTimes(1);
      const none = { updateMessage: vi.fn(async () => { throw new Error('not found'); }) };
      expect(await postAcademyDayWorkout(none as never, {} as never, line)).toEqual({ posted: false, updated: false });
    });
  });

  it('refuses absolute paces in the body', async () => {
    const steps = [{ order: 1, type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'pace', targetPaceMinPerKm: 245 }];
    const res = await post({ date: '2026-10-13', recipients: ['shahar'], workout: { name: 'x', steps } });
    expect(res.status).toBe(400);
  });

  it('each recipient gets their own pace, skipped people are skipped, and only that day goes to the watch', async () => {
    const res = await post({
      date: '2026-10-13', recipients: ['shahar', 'yoav', 'alon', 'noa', 'gil'], entryId: 'entry-1',
      workout: { name: '5 × 1 ק״מ', notes: null, steps: toLibrarySteps(model) },
    });
    const body = await res.json();
    expect(body.results.map((r: any) => [r.athleteId, r.status, r.reason ?? null])).toEqual([
      ['shahar', 'sent', null],
      ['yoav', 'saved', null],
      ['alon', 'skipped', 'has-workout'],
      // No test, band 6 with a pace: priced from the band and told so (no token → saved).
      ['noa', 'saved', null],
      // No test and a band with no pace: nothing to price with — an explicit skip, no guess.
      ['gil', 'skipped', 'no-test'],
    ]);
    expect(body.results.find((r: any) => r.athleteId === 'noa').paceBasis).toBe('band');
    const noaWrite = writes.find(w => w.table === 'weekly_plans' && w.op === 'insert' && w.row.athlete_id === 'noa')!;
    const noaDay = (noaWrite.row.parsed_workouts.workouts as ParsedWorkout[]).find(w => w.dayOfWeek === 2)!;
    expect(String((noaDay as { notes?: string }).notes ?? (noaDay as { description?: string }).description ?? '')).toContain(BAND_PACE_NOTE);

    // Shahar's week row is UPDATED with Sunday kept and Tuesday added.
    const shaharWrite = writes.find(w => w.table === 'weekly_plans' && w.op === 'update' && w.id === 'plan-s')!;
    expect(shaharWrite.row.parsed_workouts.workouts.map((w: ParsedWorkout) => w.dayOfWeek)).toEqual([0, 2]);
    // Yoav had no row: one is inserted for him.
    const yoavWrite = writes.find(w => w.table === 'weekly_plans' && w.op === 'insert' && w.row.athlete_id === 'yoav')!;
    // Published by the send although no watch got it (launch BL6): a draft is invisible to
    // run detail and the matcher. Only Tuesday in it → the whole week, 'pushed'.
    expect(yoavWrite.row).toMatchObject({ athlete_id: 'yoav', week_start_date: '2026-10-11', status: 'pushed' });
    // …and, with no watch to announce it, the app does (BL8): Yoav only.
    expect(planSaved).toHaveBeenCalledTimes(2);
    expect((planSaved.mock.calls[0] as unknown[])[0]).toMatchObject({ athleteId: 'yoav', date: '2026-10-13', failedWatch: false });

    // The pace each got is from THEIR threshold: Shahar 4:05, Yoav 4:32.
    const repOf = (workouts: ParsedWorkout[]) => workouts.find(w => w.dayOfWeek === 2)!.steps[1].repeatSteps![0];
    const shaharRep = repOf(shaharWrite.row.parsed_workouts.workouts);
    const yoavRep = repOf(yoavWrite.row.parsed_workouts.workouts);
    expect(Math.round((shaharRep.targetPaceMinPerKm! + shaharRep.targetPaceMaxPerKm!) / 2)).toBe(245);
    // (The band's arithmetic middle is within a second of its pace-at-the-middle-percentage.)
    expect(Math.abs((yoavRep.targetPaceMinPerKm! + yoavRep.targetPaceMaxPerKm!) / 2 - 272)).toBeLessThanOrEqual(1);

    // Only Shahar has Garmin; only Tuesday is pushed, against his plan row.
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({ athleteId: 'shahar', planId: 'plan-s', paceTarget: true });
    expect(pushes[0].workouts.map(w => w.dayOfWeek)).toEqual([2]);

    // Alon's week is untouched.
    expect(writes.some(w => w.id === 'plan-a')).toBe(false);
    // The entry is counted once per trainee who got it.
    expect(writes.find(w => w.table === 'academy_workout_library')?.row.use_count).toBe(6);
  });

  it('a trainee on the senior week keeps the rest of that week when one day is planned (launch BL7)', async () => {
    const run = (dayOfWeek: number, m: number): ParsedWorkout => ({ dayOfWeek, name: `d${dayOfWeek}`, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: m, targetType: 'no_target' }] } as ParsedWorkout);
    state.senior = [run(0, 10000), run(2, 12000), run(4, 8000), run(6, 20000)];
    const res = await post({ date: '2026-10-13', recipients: ['yoav'], workout: { name: 'x', steps: toLibrarySteps(model) } });
    expect((await res.json()).results[0]).toMatchObject({ athleteId: 'yoav', status: 'saved' });
    const write = writes.find(w => w.table === 'weekly_plans' && w.op === 'insert')!;
    const days = (write.row.parsed_workouts.workouts as ParsedWorkout[]).map(w => [w.dayOfWeek, w.name]);
    // Sunday, Thursday and Saturday stay the senior sessions; Tuesday is the new one.
    expect(days).toEqual([[0, 'd0'], [2, 'x'], [4, 'd4'], [6, 'd6']]);
    // Other days in the row → 'partial', still published.
    expect(write.row.status).toBe('partial');
  });

  it('a week that cannot be read stops the send: 500, nothing written, nothing on a watch', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    state.weekError = { code: '57014' };
    const res = await post({ date: '2026-10-13', recipients: ['shahar', 'yoav'], workout: { name: 'x', steps: toLibrarySteps(model) } });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Failed to send', code: 'save-failed' });
    expect(writes).toEqual([]);
    expect(pushes).toEqual([]);
  });

  it('a senior week that cannot be read stops the send for everybody, not a week of this one day', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // The first has a week of their own and would have been written before the second's read failed.
    state.weeks.shahar = { planId: 'p1', workouts: [] };
    state.seniorError = { code: '57014' };
    const res = await post({ date: '2026-10-13', recipients: ['shahar', 'yoav'], workout: { name: 'x', steps: toLibrarySteps(model) } });
    expect(res.status).toBe(500);
    expect(writes).toEqual([]);
    expect(pushes).toEqual([]);
    expect(planSaved).not.toHaveBeenCalled();
  });

  it('packs unclear: a send that would fill the week from the club’s is refused whole; one that would not is sent', async () => {
    state.packsUnclear = true;
    state.weeks.shahar = { planId: 'p1', workouts: [] };
    const workout = { name: 'x', steps: toLibrarySteps(model) };
    const res = await post({ date: '2026-10-13', recipients: ['shahar', 'yoav'], workout });
    expect([res.status, (await res.json()).code]).toEqual([400, 'pace-groups-unclear']);
    expect(state.seniorAsked).toEqual([{ orThrow: true, clearPacks: true }]);
    expect(writes).toEqual([]);
    expect(pushes).toEqual([]);
    expect(planSaved).not.toHaveBeenCalled();
    expect((await post({ date: '2026-10-13', recipients: ['shahar'], workout })).status).toBe(200);
  });

  it('a trial asked for the watch says what each watch would get, only with the switch on, and writes nothing', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-12T09:00:00Z') });
    try {
      tokens.push(...['shahar', 'alon'].map((id) => ({ id, name: id, garmin_auth: { t: 1 }, is_academy: true, groups: null })), { id: 'yoav', name: 'yoav', garmin_auth: null, is_academy: true, groups: null });
      const ask = async () => (await post({ date: '2026-10-13', recipients: ['shahar', 'alon', 'yoav'], dryRun: true, watchPreview: true, workout: { name: 'x', notes: 'הערה', steps: toLibrarySteps(model) } })).json();
      expect((await ask()).watch).toBeUndefined();
      previewIsOn = true;
      const { watch } = await ask();
      // No Garmin (yoav) = no watch to show; and only the day that is sent.
      expect(watch.copies.map((c: { athleteId: string }) => c.athleteId)).not.toContain('yoav');
      expect(watch.copies[0]).toMatchObject({ athleteId: 'shahar', sessions: [{ date: '2026-10-13', note: expect.stringContaining('הערה') }] });
      expect(watch.copies[0].sessions[0].items.length).toBeGreaterThan(0);
      raceDayOf = 'shahar';
      expect((await ask()).watch.copies.map((c: { athleteId: string }) => c.athleteId)).not.toContain('shahar');
      expect([writes, pushes]).toEqual([[], []]);
    } finally { previewIsOn = false; raceDayOf = null; vi.useRealTimers(); }
  });

  it('a trial send is refused where the send is: packs unclear for a week filled from the club’s, or a week not read', async () => {
    const ask = (id: string, dryRun: boolean) => post({ date: '2026-10-13', recipients: [id], dryRun, workout: { name: 'x', steps: toLibrarySteps(model) } });
    state.packsUnclear = true;
    const trial = await ask('yoav', true);
    const real = await ask('yoav', false);
    expect(trial.status).toBe(400);
    expect(await trial.json()).toEqual(await real.json());
    // A trainee with a week of their own needs no pack, and is told the workout as before.
    const own = await ask('shahar', true);
    expect(own.status).toBe(200);
    expect(Object.keys(await own.json()).sort()).toEqual(['dryRun', 'workout']);
    state.packsUnclear = false;
    expect((await ask('yoav', true)).status).toBe(200);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    state.weekError = { code: '57014' };
    expect((await ask('shahar', true)).status).toBe(500);
    expect(writes).toEqual([]);
    expect(pushes).toEqual([]);
    expect(planSaved).not.toHaveBeenCalled();
  });

  it('no plans table yet is still an empty week', async () => {
    state.weekError = { code: '42P01' };
    const res = await post({ date: '2026-10-13', recipients: ['shahar'], workout: { name: 'x', steps: toLibrarySteps(model) } });
    expect(res.status).toBe(200);
    expect(pushes.map((p) => p.athleteId)).toEqual(['shahar']);
  });

  it('whose trainee somebody is was not read: 503, not "not yours", and nobody is written to', async () => {
    access.mockImplementation(async (id: string) => (id === 'yoav'
      ? { denied: new Response('{}', { status: 503 }), caller: { athleteId: 'coach' }, pair: null }
      : { denied: null, caller: { athleteId: 'coach', isSuperUser: false }, pair: null }));
    const res = await post({ date: '2026-10-13', recipients: ['shahar', 'yoav'], workout: { name: 'x', steps: toLibrarySteps(model) } });
    expect(res.status).toBe(503);
    expect(writes).toEqual([]);
    expect(pushes).toEqual([]);
  });

  it('a trainee the coach does not coach is not written to', async () => {
    access.mockImplementation(async (id: string) => (id === 'yoav'
      ? { denied: new Response('no', { status: 403 }), caller: { athleteId: 'coach' }, pair: null }
      : { denied: null, caller: { athleteId: 'coach', isSuperUser: false }, pair: null }));
    const res = await post({ date: '2026-10-13', recipients: ['shahar', 'yoav'], workout: { name: 'x', steps: toLibrarySteps(model) } });
    const body = await res.json();
    expect(body.results.find((r: any) => r.athleteId === 'yoav')).toMatchObject({ status: 'skipped', reason: 'not-yours' });
    expect(writes.some(w => w.row?.athlete_id === 'yoav')).toBe(false);
  });

  it('more than 30 people: the first 30 are planned, and everybody else is in the answer as not saved and not sent', async () => {
    const many = Array.from({ length: 33 }, (_, i) => `t${i}`);
    state.trainees = many.map((id) => ({ id, name: `Name ${id}`, isAcademy: true, active: true, bandNumber: 4, hasGarmin: false }));
    state.thresholds = Object.fromEntries(many.map((id) => [id, 270]));
    tokens.push(...many.map((id) => ({ id, garmin_auth: null, is_academy: true, group_id: 'pack-1' })));
    access.mockImplementation(async (id: string) => (id === 't31'
      ? { denied: new Response('no', { status: 403 }), caller: { athleteId: 'coach' }, pair: null }
      : { denied: null, caller: { athleteId: 'coach', isSuperUser: false }, pair: null }));
    const ask = (recipients: string[], dryRun = false) => post({ date: '2026-10-13', recipients, dryRun, workout: { name: 'x', steps: toLibrarySteps(model) } });
    // The trial says it too, and only when there is somebody to name.
    expect((await (await ask(many, true)).json()).tooMany).toEqual([{ athleteId: 't30', name: 'Name t30' }, { athleteId: 't32', name: 'Name t32' }]);
    expect(await (await ask(many.slice(0, 30), true)).json()).not.toHaveProperty('tooMany');
    expect(writes).toEqual([]);
    // A name twice is one person: it takes no place of another.
    const body = await (await ask(['t0', 't0', ...many])).json();
    expect(body.results.map((r: any) => r.athleteId).sort()).toEqual([...many].sort());
    expect(body.assigned).toBe(30);
    expect(body.results.filter((r: any) => r.status === 'failed')).toEqual([
      { athleteId: 't30', name: 'Name t30', status: 'failed', reason: 'too-many' },
      { athleteId: 't32', name: 'Name t32', status: 'failed', reason: 'too-many' },
    ]);
    // Somebody else's trainee is not named, past the limit too.
    expect(body.results.find((r: any) => r.athleteId === 't31')).toEqual({ athleteId: 't31', name: '', status: 'skipped', reason: 'not-yours' });
    const planned = writes.filter((w) => w.table === 'weekly_plans' && w.op === 'insert').map((w) => w.row.athlete_id);
    expect(planned.sort()).toEqual(many.slice(0, 30).sort());
    expect(planSaved).toHaveBeenCalledTimes(30);

    writes.length = 0;
    expect((await (await ask(many.slice(0, 30))).json()).results.every((r: any) => r.status === 'saved')).toBe(true);
    writes.length = 0;
    access.mockClear();
    const all = await ask(Array.from({ length: 301 }, (_, i) => `x${i}`));
    expect([all.status, (await all.json()).reason]).toEqual([400, 'too-many']);
    expect(access).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it('no time left: whoever was not reached is in the answer as not saved and not sent, and nothing is written for them', async () => {
    const start = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(start);
    try {
      tokens.push({ id: 'noa', garmin_auth: { token: 'x' }, is_academy: true, group_id: 'pack-1' });
      const ask = () => post({ date: '2026-10-13', recipients: ['shahar', 'yoav', 'alon', 'noa'], workout: { name: 'x', steps: toLibrarySteps(model) } });
      duringPush = () => now.mockReturnValue(start + 80_000);
      const body = await (await ask()).json();
      expect(body.results.map((r: any) => [r.athleteId, r.status, r.reason ?? null])).toEqual([
        ['shahar', 'sent', null],
        ['yoav', 'failed', 'no-time-left'],
        // Skipped for their own reason, time or not.
        ['alon', 'skipped', 'has-workout'],
        ['noa', 'failed', 'no-time-left'],
      ]);
      expect(body.assigned).toBe(1);
      expect(pushes.map((p) => p.athleteId)).toEqual(['shahar']);
      expect(writes.filter((w) => ['yoav', 'noa'].includes(w.row?.athlete_id))).toEqual([]);
      expect(planSaved).not.toHaveBeenCalled();

      now.mockReturnValue(start);
      duringPush = () => now.mockReturnValue(start + 79_999);
      expect((await (await ask()).json()).results.map((r: any) => r.status)).toEqual(['sent', 'saved', 'skipped', 'sent']);
    } finally { now.mockRestore(); }
  });

  it('it broke after the first save: 500 with no code, because something may have gone out', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    duringPush = () => { throw new Error('socket hang up'); };
    const res = await post({ date: '2026-10-13', recipients: ['shahar', 'yoav'], workout: { name: 'x', steps: toLibrarySteps(model) } });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Failed to send' });
    expect(writes).not.toEqual([]);
  });

  it('whose watch is connected was not read: an error, nothing saved and nothing sent', async () => {
    tokensError = { code: '57014' };
    const res = await post({ date: '2026-10-13', recipients: ['shahar', 'yoav'], workout: { name: 'x', steps: toLibrarySteps(model) } });
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('save-failed');
    expect([writes, pushes]).toEqual([[], []]);
    expect(planSaved).not.toHaveBeenCalled();
  });

  it('the tests, the trainees or the paces set by hand not read: 500, nothing written, nothing on a watch', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const send = () => post({ date: '2026-10-13', recipients: ['shahar', 'yoav'], workout: { name: 'x', steps: toLibrarySteps(model) } });
    for (const read of ['trainees', 'thresholds'] as const) {
      state.unread = { read, code: '57014' };
      expect([read, (await send()).status]).toEqual([read, 500]);
    }
    state.unread = null;
    tables.decisions = { data: null, error: { code: '57014' } };
    expect((await send()).status).toBe(500);
    expect([writes, pushes]).toEqual([[], []]);
    expect(planSaved).not.toHaveBeenCalled();
    // The table is not there yet: nobody has any, as before.
    tables.decisions = { data: null, error: { code: '42P01' } };
    expect((await send()).status).toBe(200);
    expect(pushes.map((p) => p.athleteId)).toEqual(['shahar']);
  });

  it('GET: the paces set by hand not read: the day opens and says so; none is none', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const day = async () => { const res = await GET(new Request('http://x/api/academy/day-plan?athleteId=alon&date=2026-10-13')); return [res.status, await res.json()] as const; };
    expect((await day())[1]).not.toHaveProperty('paceAdjustUnread');
    tables.decisions = { data: null, error: { code: '57014' } };
    const [status, body] = await day();
    expect(status).toBe(200);
    expect(body).toMatchObject({ paceAdjustUnread: true, trainee: { paceAdjust: {} } });
  });

  it('GET: a day that was not read is an error, never an empty day', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const get = () => GET(new Request('http://x/api/academy/day-plan?athleteId=alon&date=2026-10-13'));
    expect((await (await get()).json()).existing.map((w: ParsedWorkout) => w.name)).toEqual(['his']);
    state.weekError = { code: '57014' };
    expect((await get()).status).toBe(500);
    state.weekError = null;
    for (const read of ['trainees', 'thresholds', 'club'] as const) {
      state.unread = { read, code: '57014' };
      expect([read, (await get()).status]).toEqual([read, 500]);
      // Not there yet is still "none".
      state.unread = { read, code: '42P01' };
      expect([read, (await get()).status]).toEqual([read, 200]);
    }
  });

  it('the primary trainee replaces their own day', async () => {
    const res = await post({ date: '2026-10-13', recipients: ['alon'], workout: { name: 'x', steps: toLibrarySteps(model) } });
    const body = await res.json();
    // No Garmin token in this fixture for Alon: saved into his plan, not pushed.
    expect(body.results[0]).toMatchObject({ athleteId: 'alon', status: 'saved' });
    const write = writes.find(w => w.id === 'plan-a')!;
    expect(write.row.parsed_workouts.workouts).toHaveLength(1);
    expect(write.row.parsed_workouts.workouts[0].name).toBe('x');
  });

  it('the answer names what the day had: both of two workouts, also before the send, and nothing for a free day', async () => {
    const of = (name: string, dayOfWeek = 2) => ({ ...state.weeks.alon.workouts[0], name, dayOfWeek });
    state.weeks.alon.workouts = [of('am'), of('pm'), of('other', 4)];
    const ask = async (over: object = {}) => (await post({ date: '2026-10-13', recipients: ['alon', 'shahar'], workout: { name: 'x', steps: toLibrarySteps(model) }, ...over })).json();
    expect((await ask({ dryRun: true })).replaces).toEqual([{ athleteId: 'alon', names: ['am', 'pm'] }]);
    expect(writes).toEqual([]);
    const { results } = await ask();
    expect(results.find((r: any) => r.athleteId === 'alon')).toMatchObject({ status: 'saved', replaced: ['am', 'pm'] });
    expect(results.find((r: any) => r.athleteId === 'shahar')).not.toHaveProperty('replaced');
    // What is replaced is as it was: the whole day, and nothing else of the week.
    expect(writes.find((x) => x.id === 'plan-a')!.row.parsed_workouts.workouts.map((x: ParsedWorkout) => x.name)).toEqual(['x', 'other']);
  });

  // ── `expected`: what the app believes is on the first recipient's day ──
  describe('expected', () => {
    const send = (expected: unknown, recipients = ['alon']) => post({
      date: '2026-10-13', recipients, workout: { name: 'x', steps: toLibrarySteps(model) }, expected,
    });
    const nothingHappened = () => {
      expect(writes).toEqual([]);
      expect(pushes).toEqual([]);
      expect(planSaved).not.toHaveBeenCalled();
    };
    const day = (name: string | undefined, dayOfWeek = 2, steps = state.weeks.alon.workouts[0].steps) => ({ dayOfWeek, name, steps } as ParsedWorkout);

    it('GET says that the check exists, and its names pass it', async () => {
      const got = await (await GET(new Request('http://x/api/academy/day-plan?athleteId=alon&date=2026-10-13'))).json();
      expect(got.checksExpected).toBe(true);
      expect((await send(got.existing.map((w: ParsedWorkout) => w.name))).status).toBe(200);
    });

    it('a day believed free that holds a workout: 409 with its name, nothing written for anybody', async () => {
      const res = await send([], ['alon', 'shahar']);
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: 'The day holds something else', code: 'day-changed', athleteId: 'alon', existing: ['his'] });
      nothingHappened();
    });

    it('another workout than the one believed: 409', async () => {
      const res = await send(['hers']);
      expect(res.status).toBe(409);
      expect((await res.json()).existing).toEqual(['his']);
      nothingHappened();
    });

    it('a workout that is gone: 409 with an empty list', async () => {
      state.weeks.alon.workouts = [];
      const res = await send(['his']);
      expect(res.status).toBe(409);
      expect((await res.json()).existing).toEqual([]);
      nothingHappened();
    });

    it('the day is as believed: it is replaced as today', async () => {
      const res = await send(['his']);
      expect(res.status).toBe(200);
      expect((await res.json()).results[0]).toMatchObject({ athleteId: 'alon', status: 'saved' });
    });

    describe('expectedVersions', () => {
      const ask = async () => (await GET(new Request('http://x/api/academy/day-plan?athleteId=alon&date=2026-10-13'))).json();
      const sendSeen = (over: object, recipients = ['alon']) => post({ date: '2026-10-13', recipients, workout: { name: 'x', steps: toLibrarySteps(model) }, ...over });
      const otherSteps = () => { const [w] = state.weeks.alon.workouts; state.weeks.alon.workouts = [{ ...w, steps: [...w.steps, ...w.steps] }]; };

      it('GET gives one for each workout of the day, and they pass', async () => {
        const got = await ask();
        expect(got.existingVersions).toHaveLength(got.existing.length);
        expect(got.existingVersions).toHaveLength(1);
        expect((await sendSeen({ expected: ['his'], expectedVersions: got.existingVersions })).status).toBe(200);
      });

      it('the same name with other steps: 409 with the day as it is now, and nothing written for anybody', async () => {
        const { existingVersions: seen } = await ask();
        otherSteps();
        const res = await sendSeen({ expected: ['his'], expectedVersions: seen }, ['alon', 'shahar']);
        expect(res.status).toBe(409);
        const now = (await ask()).existingVersions;
        expect(now).not.toEqual(seen);
        expect(await res.json()).toEqual({ error: 'The day holds something else', code: 'day-changed', athleteId: 'alon', existing: ['his'], existingVersions: now });
        nothingHappened();
      });

      it('they are checked without the names too, and an app that sends only names is answered as before', async () => {
        const { existingVersions: seen } = await ask();
        otherSteps();
        expect((await sendSeen({ expectedVersions: seen })).status).toBe(409);
        expect((await sendSeen({ expectedVersions: [] })).status).toBe(409);
        nothingHappened();
        expect((await send(['his'])).status).toBe(200);
      });

      it.each([['text', 'abc'], ['numbers', [1]], ['null', null]])('%s is no list of versions: 400, nothing written', async (_n, bad) => {
        expect((await sendSeen({ expectedVersions: bad })).status).toBe(400);
        nothingHappened();
      });
    });

    it('a free day believed free is sent, whatever the other days hold', async () => {
      const res = await send([], ['shahar']);
      expect(res.status).toBe(200);
      expect(pushes.map((p) => p.athleteId)).toEqual(['shahar']);
    });

    it('a two-part day needs both, in any order', async () => {
      state.weeks.alon.workouts = [day('am'), day('pm')];
      expect((await send(['am'])).status).toBe(409);
      expect((await send(['am', 'am'])).status).toBe(409);
      nothingHappened();
      expect((await send(['pm', ' am '])).status).toBe(200);
    });

    it('a workout with no name is an empty name, and a rest day counts: both as GET lists them', async () => {
      state.weeks.alon.workouts = [day(undefined)];
      const res = await send([]);
      expect(res.status).toBe(409);
      expect((await res.json()).existing).toEqual(['']);
      state.weeks.alon.workouts = [day('rest', 2, [])];
      expect((await send([])).status).toBe(409);
      nothingHappened();
      expect((await send(['rest'])).status).toBe(200);
    });

    it('it is about the first recipient only: another one who is busy is skipped as today', async () => {
      const res = await send([], ['shahar', 'alon']);
      expect(res.status).toBe(200);
      expect((await res.json()).results.find((r: any) => r.athleteId === 'alon')).toMatchObject({ status: 'skipped', reason: 'has-workout' });
      expect(writes.some((w) => w.id === 'plan-a')).toBe(false);
    });

    it.each([[null], ['his'], [[1]], [{}]])('%j is not a list of names: 400, never a send without the check', async (bad) => {
      expect((await send(bad)).status).toBe(400);
      nothingHappened();
    });
  });

  // Any other reason reads in the app as "not saved and not sent" (AcademyWatchFlowRules.swift).
  it('another send still running: the day is saved, and the reason is the one the app knows', async () => {
    busy = true;
    const res = await post({ date: '2026-10-13', recipients: ['shahar'], workout: { name: 'x', steps: toLibrarySteps(model) } });
    expect((await res.json()).results[0]).toMatchObject({ athleteId: 'shahar', status: 'failed', reason: 'push-failed', detail: expect.stringContaining('בעוד כמה דקות') });
    expect(writes.some((w) => w.id === 'plan-s' && w.row.parsed_workouts)).toBe(true);
    expect(alerted).not.toHaveBeenCalled(); // the other send answers for itself
  });

  it('marked "monitoring only": the day is saved, never "sent", with its own word, no alert and no "the watch failed" to the trainee', async () => {
    monitorOnly = true;
    try {
      const res = await post({ date: '2026-10-13', recipients: ['shahar'], workout: { name: 'x', steps: toLibrarySteps(model) } });
      expect((await res.json()).results[0]).toMatchObject({ athleteId: 'shahar', status: 'failed', reason: 'push-failed', monitorOnly: true, detail: expect.stringContaining('מעקב בלבד') });
    } finally { monitorOnly = false; }
    expect(writes.some((w) => w.id === 'plan-s' && w.row.parsed_workouts)).toBe(true);
    expect(writes.some((w) => w.table === 'weekly_plans' && Object.keys(w.row).join() === 'status')).toBe(false);
    expect(alerted).not.toHaveBeenCalled();
    expect((planSaved.mock.calls.at(-1) as unknown[])[0]).toMatchObject({ athleteId: 'shahar', failedWatch: false });
  });

  it('the watch did not take it: one alert for the send (F-13)', async () => {
    fails = true;
    tokens.push({ id: 'alon', garmin_auth: { token: 'y' }, is_academy: true });
    await post({ date: '2026-10-13', recipients: ['shahar', 'alon'], workout: { name: 'x', steps: toLibrarySteps(model) } });
    expect(alerted.mock.calls).toEqual([[{ about: '2026-10-11', failed: pushes.length, total: pushes.length }]]);
  });

  it('a race keeps the day on the watch: saved, never "sent", and the plan keeps the status of its save', async () => {
    raceDay = true;
    const res = await post({ date: '2026-10-13', recipients: ['shahar'], workout: { name: 'x', steps: toLibrarySteps(model) } });
    expect((await res.json()).results[0]).toMatchObject({ athleteId: 'shahar', status: 'saved', reason: 'nothing-to-send', kept: 'race', detail: expect.stringContaining('מרוץ') });
    expect(planSaved).toHaveBeenCalledTimes(1);
  });

  // ── The coach's pace update (coach tools, migration 141) ──
  const update = (changes: Record<string, number>, weekStart = '2026-10-11') => {
    tables.tests = [{ athlete_id: 'shahar', test_date: '2026-09-01', duration_sec: 1800, distance_m: 6667, excluded_reason: null, status: 'approved' }];
    tables.decisions = { data: [{ athlete_id: 'shahar', kind: 'pace', action: 'apply', basis_test_date: '2026-09-01', week_start: weekStart, changes, created_at: '2026-10-10T08:00:00Z', coach: { name: 'Sahar' } }], error: null };
  };
  const shaharRep = () => {
    const w = writes.find(x => x.table === 'weekly_plans' && x.op === 'update' && x.id === 'plan-s')!;
    const tue = (w.row.parsed_workouts.workouts as ParsedWorkout[]).find(d => d.dayOfWeek === 2)!;
    return { tue, rep: tue.steps[1].repeatSteps![0] };
  };

  it('the club\'s other days, saved with the first workout, have the update as well', async () => {
    update({ tempo: 6 });
    state.weeks.shahar = { planId: null, workouts: [] };
    tokens.find((t) => t.id === 'shahar')!.group_id = 'pack-1';
    const day = (dayOfWeek: number) => ({ dayOfWeek, name: `d${dayOfWeek}`, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'pace', targetZone: 'threshold', targetPaceMinPerKm: 266, targetPaceMaxPerKm: 274 }] } as ParsedWorkout);
    state.senior = [day(2), day(4)];
    expect((await post({ date: '2026-10-13', recipients: ['shahar'], workout: { name: 'x', steps: toLibrarySteps(model) } })).status).toBe(200);
    const all = writes.find((x) => x.table === 'weekly_plans' && x.op === 'insert')!.row.parsed_workouts.workouts as ParsedWorkout[];
    const thu = all.find((w) => w.dayOfWeek === 4)!;
    expect([thu.steps[0].targetPaceMinPerKm, thu.steps[0].targetPaceMaxPerKm, thu.paceAdjust]).toEqual([272, 280, { tempo: 6 }]);
  });

  it('sends at the pace update in force: the pace the screen shows is the pace stored, with the marker', async () => {
    update({ reps: -7 });
    await post({ date: '2026-10-13', recipients: ['shahar'], workout: { name: '5 × 1 ק״מ', notes: null, steps: toLibrarySteps(model) } });
    const { tue, rep } = shaharRep();
    const sent = Math.round((rep.targetPaceMinPerKm! + rep.targetPaceMaxPerKm!) / 2);
    expect(sent).toBe(238);
    // The adjust screen and the send screen draw the same number.
    expect(mainPace(model, 270, { reps: -7 })!.sec).toBe(sent);
    expect(tue.paceAdjust).toEqual({ reps: -7 });
    // The warmup is easy and stays where the test puts it.
    expect(tue.steps[0].targetPaceMinPerKm).toBe(resolveLibraryWorkout({ name: 'x', notes: null, steps: toLibrarySteps(model) }, { thresholdPaceSec: 270, dayOfWeek: 2 })!.steps[0].targetPaceMinPerKm);
    // A later update moves it by the difference only, never twice.
    expect(applyPaceAdjust(tue, 270, { reps: -7 })).toBe(tue);
    expect(applyPaceAdjust(tue, 270, { reps: -10 }).steps[1].repeatSteps![0].targetPaceMinPerKm).toBe(rep.targetPaceMinPerKm! - 3);
  });

  it('an update that applies from a later week does not touch this one', async () => {
    update({ reps: -7 }, '2026-10-18');
    await post({ date: '2026-10-13', recipients: ['shahar'], workout: { name: 'x', notes: null, steps: toLibrarySteps(model) } });
    const { tue, rep } = shaharRep();
    expect(Math.round((rep.targetPaceMinPerKm! + rep.targetPaceMaxPerKm!) / 2)).toBe(245);
    expect(tue.paceAdjust).toBeUndefined();
  });

  it('without 141 the week written is byte-identical to the book without the coach tools, and says what it was priced from', async () => {
    tables.decisions = { data: null, error: { code: '42P01', message: 'relation "academy_coach_decisions" does not exist' } };
    tables.tests = [{ athlete_id: 'shahar', test_date: '2026-09-01', duration_sec: 1800, distance_m: 6667, excluded_reason: null, status: 'approved' }];
    const steps = toLibrarySteps(model);
    await post({ date: '2026-10-13', recipients: ['shahar'], workout: { name: '5 × 1 ק״מ', notes: null, steps } });
    const w = writes.find(x => x.table === 'weekly_plans' && x.op === 'update' && x.id === 'plan-s')!;
    const expected = normalizeParsedWorkouts({
      workouts: mergeDay(state.weeks.shahar.workouts, withPacedFor(resolveLibraryWorkout({ name: '5 × 1 ק״מ', notes: null, steps }, { thresholdPaceSec: 270, dayOfWeek: 2 })!, 270)),
    });
    expect(JSON.stringify(w.row.parsed_workouts)).toBe(JSON.stringify(expected));
  });

  // ── A workout in a pack's paces: the library's, or the club's (`workout.paceLane`) ──
  describe('paceLane', () => {
    const DATE = '2026-10-13';
    const g = (min: number, max = min) => ({ min, max });
    const club: ParsedWorkout['steps'] = [
      { order: 1, type: 'warmup', durationType: 'distance', durationValue: 3000, targetType: 'no_target' },
      { order: 2, type: 'interval', durationType: 'distance', durationValue: 1000, targetType: 'no_target', repeatCount: 5, repeatSteps: [
        { order: 1, type: 'interval', durationType: 'distance', durationValue: 1000, targetType: 'pace', targetPaceMinPerKm: 200, targetPaceMaxPerKm: 204, group2Pace: g(206, 210), group3Pace: g(220, 226), notes: '3:20 (3:26) ((3:40)) חזק' },
        { order: 2, type: 'rest', durationType: 'time', durationValue: 120, targetType: 'no_target', notes: 'הליכה' },
      ] },
    ];
    const send = (paceLane: unknown, over: Record<string, unknown> = {}, recipients = ['shahar']) => post({ date: DATE, recipients, workout: { name: 'אימון שלישי', notes: null, steps: club, paceLane, ...over } });
    const tuesday = () => (writes.find(w => w.table === 'weekly_plans' && w.op === 'update' && w.id === 'plan-s')!.row.parsed_workouts.workouts as ParsedWorkout[]).find(w => w.dayOfWeek === 2)!;

    it.each([1, 2, 3])('pack %i: what the club week of the same workout gives the same trainee', async (lane) => {
      state.club = { workouts: [{ dayOfWeek: 2, name: 'שלישי', description: 'בערב', steps: club }] };
      const seen = await (await GET(new Request(`http://x/api/academy/day-plan?athleteId=shahar&date=${DATE}&lane=${lane}`))).json();
      expect(seen.takesClubPaces).toBe(true);
      const today = seen.senior.today;
      await post({ date: DATE, recipients: ['shahar'], workout: { name: today.name, notes: today.notes, steps: today.steps } });
      const before = tuesday();
      writes.length = 0;
      expect((await (await send(lane, { name: today.name, notes: 'בערב' })).json()).results[0]).toMatchObject({ status: 'sent' });
      expect(tuesday()).toEqual(before);
      // The pack's pace, moved from its reference to the trainee's 4:30: never the pack's own number.
      const [fast, slow] = [[200, 204], [206, 210], [220, 226]][lane - 1];
      const rep = tuesday().steps[1].repeatSteps![0];
      expect(Math.abs(rep.targetPaceMinPerKm! - (fast * 270) / state.refs[lane])).toBeLessThanOrEqual(1);
      expect(Math.abs(rep.targetPaceMaxPerKm! - (slow * 270) / state.refs[lane])).toBeLessThanOrEqual(1);
      expect(JSON.stringify(tuesday())).not.toMatch(/\d:\d{2}/);
    });

    it('a range with one end is one pace, and a step without a pace stays without one', async () => {
      for (const end of ['targetPaceMinPerKm', 'targetPaceMaxPerKm']) {
        writes.length = 0;
        await send(1, { steps: [
          { order: 1, type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'pace', [end]: 203 },
          { order: 2, type: 'cooldown', durationType: 'distance', durationValue: 2000, targetType: 'no_target' },
        ] });
        const [paced, open] = tuesday().steps;
        expect(Math.abs((paced.targetPaceMinPerKm! + paced.targetPaceMaxPerKm!) / 2 - 270), end).toBeLessThanOrEqual(1);
        expect(paced.targetPaceMinPerKm!).toBeLessThan(paced.targetPaceMaxPerKm!);
        expect(open.targetPaceMinPerKm).toBeUndefined();
        expect(open.targetPaceMaxPerKm).toBeUndefined();
      }
    });

    it('before the send: the workout as it would go, with nothing written; the same note is in the answer of the send', async () => {
      const notes = 'נפגשים ב-19:30 · לרוץ ב-3:20 (3:26) ((3:40))';
      const ask = (dryRun: boolean, id = 'shahar') => post({ date: DATE, recipients: [id], dryRun, workout: { name: 'אימון', notes, steps: club, paceLane: 1 } });
      const dry = await (await ask(true)).json();
      expect(dry).toMatchObject({ dryRun: true, workout: { name: 'אימון', notes: 'נפגשים ב-19:30 · לרוץ' } });
      expect(dry.workout.steps[1].repeatSteps[0].intensity).toBeTruthy();
      expect(dry.workout.review).toEqual([]);
      const text = await post({ date: DATE, recipients: ['shahar'], dryRun: 'true', workout: { name: 'x', steps: club, paceLane: 1 } });
      expect([text.status, (await text.json()).reason]).toEqual([400, 'bad-dry-run']);
      const doubt = await (await post({ date: DATE, recipients: ['shahar'], dryRun: true, workout: { name: 'x', notes: 'דבוקה 2 4:44', steps: club, paceLane: 1 } })).json();
      expect(doubt.workout).toMatchObject({ notes: 'דבוקה 2 4:44', review: ['time-in-note'] });
      expect(writes).toEqual([]);
      expect(pushes).toEqual([]);
      expect((await (await ask(false)).json()).workout).toEqual({ name: 'אימון', notes: 'נפגשים ב-19:30 · לרוץ' });
      expect(tuesday().description).toBe('נפגשים ב-19:30 · לרוץ');
      access.mockImplementation(async () => ({ denied: new Response('no', { status: 403 }), caller: { athleteId: 'coach' }, pair: null }));
      expect((await ask(true)).status).toBe(403);
    });

    // Item 144: what a coach sees before adding from the book is what the day's send would write.
    it.each([1, 2, 3])('pack %i: the preview from the book has the paces of the send, with a pace update too', async (lane) => {
      switches = [{ feature: 'book_club_to_trainee', scope_type: 'club', scope_id: '*', enabled: true }];
      update({ reps: -7 });
      const { POST: fit } = await import('@/app/api/academy/day-plan/club-fit/route');
      const workout = { name: 'אימון שלישי', notes: 'בערב', steps: club, paceLane: lane };
      const seen = await (await fit(new Request('http://x/api/academy/day-plan/club-fit', { method: 'POST', body: JSON.stringify({ athleteId: 'shahar', date: DATE, workout }) }))).json();
      expect(seen).toMatchObject({ fits: true, lane, thresholdSec: 270, paceBasis: 'test' });
      expect(seen.preview.paceAdjust, 'the pace update is in it').toBeTruthy();
      expect(writes).toEqual([]);
      await send(lane, { notes: 'בערב' });
      const [sent] = normalizeParsedWorkouts({ workouts: [seen.preview] }).workouts;
      expect(tuesday().steps).toEqual(sent.steps);
      // And the relative steps, put in the week as a workout of the academy's book, come to the same.
      expect(applyPaceAdjust(withPacedFor(resolveLibraryWorkout(seen.workout, { thresholdPaceSec: 270, dayOfWeek: 2 })!, 270), 270, seen.preview.paceAdjust ?? {})).toEqual(seen.preview);
      switches = [];
    });

    it('a name that holds the pack’s pace is said by the structure', async () => {
      await send(1, { name: '5 × 1 ק״מ ב-3:20' });
      expect(tuesday().name).not.toMatch(/\d:\d{2}/);
      expect(tuesday().name).toContain('5');
    });

    it('a wrong pack, wrong steps or packs that are not clear: 400 with the reason, and nothing is written', async () => {
      for (const lane of [0, 4, '1', 1.5, true]) {
        const res = await send(lane);
        expect([res.status, (await res.json()).reason], String(lane)).toEqual([400, 'bad-pace-lane']);
      }
      const steps = await send(1, { steps: [{ type: 'active' }] });
      expect([steps.status, (await steps.json()).reason]).toEqual([400, 'bad-steps']);
      state.packsUnclear = true;
      const none = await send(2);
      expect(none.status).toBe(400);
      expect(await none.json()).toEqual({ error: 'pace groups unclear', reason: 'pace-groups-unclear', code: 'pace-groups-unclear' });
      expect(writes).toEqual([]);
      expect(pushes).toEqual([]);
    });

    it('the club session of the GET: packs unclear or unread, the workout is there without a pace', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      state.club = { workouts: [{ dayOfWeek: 2, name: 'שלישי', steps: club }] };
      const day = async () => (await GET(new Request(`http://x/api/academy/day-plan?athleteId=shahar&date=${DATE}&lane=1`))).json();
      const clear = await day();
      expect(clear).not.toHaveProperty('packsUnclear');
      expect(clear.senior.today.steps[1].repeatSteps[0].intensity).toBeTruthy();
      for (const unread of [false, true]) {
        state.packsUnclear = !unread;
        state.refsError = unread;
        const seen = await day();
        expect(seen.packsUnclear, String(unread)).toBe(true);
        const rep = seen.senior.today.steps[1].repeatSteps[0];
        expect(rep).toMatchObject({ durationValue: 1000, targetType: 'no_target', notes: 'חזק' });
        expect(JSON.stringify(seen.senior)).not.toMatch(/intensity|targetPace|targetZone|\d:\d{2}/);
      }
    });

    it('references that cannot be read stop the send', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      state.refsError = true;
      expect((await send(1)).status).toBe(500);
      expect(writes).toEqual([]);
      expect(pushes).toEqual([]);
    });

    it('another coach’s trainee is refused as before', async () => {
      access.mockImplementation(async (id: string) => (id === 'yoav'
        ? { denied: new Response('no', { status: 403 }), caller: { athleteId: 'coach' }, pair: null }
        : { denied: null, caller: { athleteId: 'coach', isSuperUser: false }, pair: null }));
      expect((await send(1, {}, ['yoav'])).status).toBe(403);
      expect(writes).toEqual([]);
      const { results } = await (await send(1, {}, ['shahar', 'yoav'])).json();
      expect(results.find((r: { athleteId: string }) => r.athleteId === 'yoav')).toMatchObject({ status: 'skipped', reason: 'not-yours' });
      expect(writes.some(w => w.row?.athlete_id === 'yoav')).toBe(false);
    });

    it('a day somebody else in the list already has is not replaced', async () => {
      const { results } = await (await send(1, {}, ['shahar', 'alon'])).json();
      expect(results.find((r: { athleteId: string }) => r.athleteId === 'alon')).toMatchObject({ status: 'skipped', reason: 'has-workout' });
      expect(writes.some(w => w.id === 'plan-a')).toBe(false);
    });

    it('without it, paces in numbers are refused with the answer the apps know', async () => {
      for (const lane of [undefined, null]) {
        const res = await send(lane);
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: 'Steps must be relative to threshold, not absolute paces' });
      }
    });
  });

  describe('a second workout beside the one that is there', () => {
    const steps = [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }] as ParsedWorkout['steps'];
    const has = (...names: string[]) => { state.weeks.shahar = { planId: 'plan-s', workouts: names.map((name, i) => ({ dayOfWeek: 2, name, steps, ...(names.length > 1 ? { partIndex: i + 1 } : {}) })) }; };
    const send = (extra: object = {}) => post({ date: '2026-10-13', recipients: ['shahar'], mode: 'add', workout: { name: 'second', steps: toLibrarySteps(model) }, ...extra });
    const get = async () => (await GET(new Request('http://x/api/academy/day-plan?athleteId=shahar&date=2026-10-13'))).json();
    const saved = () => (writes.find((w) => w.table === 'weekly_plans')!.row.parsed_workouts.workouts as ParsedWorkout[]).filter((w) => w.dayOfWeek === 2);
    beforeEach(() => { switches = [{ feature: 'watch_second_workout', scope_type: 'athlete', scope_id: 'coach', enabled: true }]; has('first'); });
    afterEach(() => { switches = []; rowNow = []; });

    it('both are saved and sent; the first keeps its key, and nothing was replaced', async () => {
      const before = (normalizeParsedWorkouts({ workouts: state.weeks.shahar.workouts }).workouts as ParsedWorkout[])[0].workoutKey;
      const { results } = await (await send()).json();
      expect(results[0]).toMatchObject({ status: 'sent' });
      expect(results[0].replaced ?? []).toEqual([]);
      expect(saved().map((w) => w.name)).toEqual(['first', 'second']);
      expect(saved()[0].workoutKey).toBe(before);
      expect(new Set(saved().map((w) => w.workoutKey)).size).toBe(2);
      expect(pushes).toHaveLength(1);
      expect(pushes[0].workouts.map((w) => w.name)).toEqual(['first', 'second']);
      // The next read of the stored week says the same keys.
      expect((normalizeParsedWorkouts({ workouts: saved() }).workouts as ParsedWorkout[]).map((w) => w.workoutKey)).toEqual(saved().map((w) => w.workoutKey));
    });

    it('a place that was already used on the day is not used again', async () => {
      onRecord = [{ workout_key: 'day-2-part-2-main' }, { workout_key: 'day-4-part-5-main' }, { workout_key: null }];
      try {
        expect((await (await send()).json()).results[0]).toMatchObject({ status: 'sent' });
        expect(saved().map((w) => w.partIndex)).toEqual([1, 3]);
      } finally { onRecord = []; }
    });

    it('it is not known which places were used: nothing is saved or sent', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      recordError = { code: '57014' };
      try {
        const res = await send();
        expect([res.status, (await res.json()).code]).toEqual([500, 'save-failed']);
        expect([writes, pushes]).toEqual([[], []]);
        // A send that replaces the day does not ask.
        expect((await send({ mode: undefined })).status).toBe(200);
      } finally { recordError = null; vi.restoreAllMocks(); }
    });

    it('the new one was taken for one that was run: saved, not on the watch, never sent', async () => {
      heldLast = true;
      try {
        expect((await (await send()).json()).results[0]).toMatchObject({ status: 'saved', reason: 'nothing-to-send', detail: expect.stringContaining('אחד מאימוני היום לא נשלח'), days: [raceDate], unclearDays: [] });
        expect((await (await send({ mode: undefined })).json()).results[0]).toMatchObject({ status: 'sent', days: [raceDate], unclearDays: [] });
      } finally { heldLast = false; }
    });

    it('the trial takes it, writes nothing, and says nothing is replaced', async () => {
      const res = await send({ dryRun: true, expected: ['first'] });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.dryRun).toBe(true);
      expect(body).not.toHaveProperty('replaces');
      expect([writes, pushes]).toEqual([[], []]);
    });

    it('the day is not what the coach saw: refused, with nothing saved or sent', async () => {
      const { existingVersions } = await get();
      expect((await send({ expected: ['first'], expectedVersions: existingVersions })).status).toBe(200);
      writes.length = 0; pushes.length = 0;
      has('changed');
      for (const seen of [{ expected: ['first'] }, { expectedVersions: existingVersions }, { expected: [] }]) {
        const res = await send(seen);
        expect([res.status, (await res.json()).code]).toEqual([409, 'day-changed']);
      }
      expect([writes, pushes]).toEqual([[], []]);
    });

    it('the day was saved between the read and the write: refused as well', async () => {
      const stored = (name: string) => [{ id: 'plan-s', athlete_id: 'shahar', status: 'pushed', parsed_workouts: { workouts: [{ dayOfWeek: 2, name, steps }] } }];
      rowNow = stored('changed');
      const res = await send({ expected: ['first'] });
      expect([res.status, (await res.json()).code]).toEqual([409, 'day-changed']);
      expect([writes, pushes]).toEqual([[], []]);
      rowNow = stored('first');
      expect((await send({ expected: ['first'] })).status).toBe(200);
      expect(saved().map((w) => w.name)).toEqual(['first', 'second']);
    });

    it('a free day gets a day of one', async () => {
      state.weeks.shahar = { planId: 'plan-s', workouts: [{ dayOfWeek: 2, name: 'rest', steps: [] }] };
      expect((await send()).status).toBe(200);
      expect(saved().map((w) => w.name)).toEqual(['second']);
    });

    it('with no field the day is replaced, as before, and the answer says so', async () => {
      const { results } = await (await send({ mode: undefined })).json();
      expect(results[0].replaced).toEqual(['first']);
      expect(saved().map((w) => w.name)).toEqual(['second']);
    });

    it.each<[string, () => void, object, number, string]>([
      ['the switch is off', () => { switches = []; }, {}, 409, 'add-off'],
      ['the day has two', () => has('first', 'other'), {}, 409, 'day-full'],
      ['another word', () => {}, { mode: 'beside' }, 400, 'bad-mode'],
    ])('%s: refused, the trial too, with nothing saved or sent', async (_n, set, extra, status, code) => {
      set();
      for (const dryRun of [false, true]) {
        const res = await send({ ...extra, dryRun });
        expect([res.status, (await res.json()).code]).toEqual([status, code]);
      }
      expect([writes, pushes]).toEqual([[], []]);
    });

    it('the day is left as it is on the watch: saved, and the answer names the day', async () => {
      unclear = true;
      try {
        const { results } = await (await send({ mode: undefined })).json();
        expect(results[0]).toMatchObject({ status: 'saved', oldStays: true, code: 'ran-unclear', days: [raceDate], detail: expect.stringContaining('13.10') });
        expect(results[0]).not.toHaveProperty('kept');
      } finally { unclear = false; }
    });

    it('the same workout saved again is not one that was replaced', async () => {
      await send({ mode: undefined });
      const now = saved();
      state.weeks.shahar = { planId: 'plan-s', workouts: [...now, { dayOfWeek: 2, name: 'other', steps }] };
      const { results } = await (await send({ mode: undefined })).json();
      expect(results[0].replaced).toEqual(['other']);
    });

    it('somebody else in the list who has a workout is left alone', async () => {
      const { results } = await (await send({ recipients: ['shahar', 'alon'] })).json();
      expect(results.find((r: { athleteId: string }) => r.athleteId === 'alon')).toMatchObject({ status: 'skipped', reason: 'has-workout' });
      expect(writes.some((w) => w.id === 'plan-a')).toBe(false);
    });

    it('GET offers it on a day of one only, and only with the switch', async () => {
      expect((await get()).takesAdd).toBe(true);
      has('first', 'other');
      expect(await get()).not.toHaveProperty('takesAdd');
      has();
      expect(await get()).not.toHaveProperty('takesAdd');
      has('first');
      switches = [];
      expect(await get()).not.toHaveProperty('takesAdd');
    });
  });
});
