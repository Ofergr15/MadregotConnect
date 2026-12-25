import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PaceGroupsUnclearError } from '@/lib/plans/pace-group';
import type { ParsedWorkout } from '@/lib/ai/types';
import { BAND_PACE_NOTE, bandThresholdSec, decideRecipients, hasWorkoutOn, mergeDay, withBandNote } from '@/lib/academy/day-send';
import { effortFromPace, effortFromZone, toLibrarySteps, type BookStep } from '@/lib/academy/book-steps';
import { resolveLibraryWorkout } from '@/lib/academy/library';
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
  for (const m of ['select', 'eq', 'in', 'is', 'order', 'limit']) q[m] = () => q;
  q.maybeSingle = async () => ({ data: null, error });
  return { from: () => q };
};
const planSaved = vi.fn(async () => {});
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
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));

let busy = false;
let raceDay = false;
const pushes: Array<{ athleteId: string; workouts: ParsedWorkout[]; planId: string | null; paceTarget: boolean }> = [];
vi.mock('@/lib/garmin/push-week', () => ({
  pushWeekToAthlete: async (args: { athlete: { id: string }; plannedWorkouts: ParsedWorkout[]; planId: string | null; paceTarget: boolean }) => {
    pushes.push({ athleteId: args.athlete.id, workouts: args.plannedWorkouts, planId: args.planId, paceTarget: args.paceTarget });
    if (busy) return { athleteId: args.athlete.id, athleteName: '', status: 'failed', error: 'send-running: x', busy: true };
    if (raceDay) return { athleteId: args.athlete.id, athleteName: '', status: 'success', workoutIds: [], nothingSent: true };
    return { athleteId: args.athlete.id, athleteName: '', status: 'success' };
  },
}));

type Row = Record<string, any>;
const tables: { decisions: { data: Row[] | null; error: unknown }; tests: Row[] } = { decisions: { data: [], error: null }, tests: [] };
const writes: Array<{ table: string; op: string; row: Row; id?: unknown }> = [];
const tokens: Row[] = [];
function query(table: string) {
  let op = 'select';
  let row: Row = {};
  let id: unknown;
  const q: any = {
    select: () => q, in: () => q, eq: (_c: string, v: unknown) => { id = v; return q; }, is: () => q, order: () => q,
    insert: (r: Row) => { op = 'insert'; row = r; return q; },
    update: (r: Row) => { op = 'update'; row = r; return q; },
    single: async () => {
      writes.push({ table, op, row, id });
      return { data: { id: op === 'insert' ? `new-${writes.length}` : id }, error: null };
    },
    maybeSingle: async () => ({ data: table === 'academy_workout_library' ? { use_count: 3 } : null, error: null }),
    then: (ok: (v: unknown) => unknown) => {
      if (op !== 'select') writes.push({ table, op, row, id });
      const answer = table === 'athletes' && op === 'select' ? { data: tokens, error: null }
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
    tokens.length = 0;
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
    expect(await res.json()).toEqual({ error: 'Failed to send' });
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

  it('without 141 the week written is byte-identical to the book without the coach tools', async () => {
    tables.decisions = { data: null, error: { code: '42P01', message: 'relation "academy_coach_decisions" does not exist' } };
    tables.tests = [{ athlete_id: 'shahar', test_date: '2026-09-01', duration_sec: 1800, distance_m: 6667, excluded_reason: null, status: 'approved' }];
    const steps = toLibrarySteps(model);
    await post({ date: '2026-10-13', recipients: ['shahar'], workout: { name: '5 × 1 ק״מ', notes: null, steps } });
    const w = writes.find(x => x.table === 'weekly_plans' && x.op === 'update' && x.id === 'plan-s')!;
    const expected = normalizeParsedWorkouts({
      workouts: mergeDay(state.weeks.shahar.workouts, resolveLibraryWorkout({ name: '5 × 1 ק״מ', notes: null, steps }, { thresholdPaceSec: 270, dayOfWeek: 2 })!),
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
});
