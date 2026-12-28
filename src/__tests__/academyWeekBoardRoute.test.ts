import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import type { WorkoutStep } from '@/lib/ai/types';
import { oneWorkPace, paceOff } from '@/lib/academy/week-board';
import { createMemoryDb, uid } from './helpers/memory-db';
import { failingReads } from './helpers/failing-reads';

/**
 * GET /api/academy/week-board — the v2 additions (trainee-experience-v2 screen 2): the ⚡
 * of every run and every planned session and the two totals, the footer marks (feel,
 * comments with and without Stream, a record), the off-plan line, the rest days, and that
 * every field the coach's screen already reads is still there.
 *
 * The grading engine is mocked (it has its own tests); the loads run for real against the
 * memory database, so the ⚡ here is the number /api/academy/load would print.
 */

const TRAINEE = uid();
const COACH = uid();
const STRANGER = uid();

const israelDay = (offset = 0) => {
  const d = new Date(Date.now() + offset * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
};
const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
// A finished week: the Sunday two weeks back, so nothing in it depends on today.
const today = israelDay();
const thisSunday = addDays(today, -new Date(`${today}T12:00:00Z`).getUTCDay());
const SUN = addDays(thisSunday, -14);
const MON = addDays(SUN, 1);
const TUE = addDays(SUN, 2);
const THU = addDays(SUN, 4);

const caller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: () => caller(),
  requireCallerForAthlete: () => caller(),
}));
vi.mock('@/lib/academy/pairing-server', () => ({
  mayCoach: async (c: { athleteId: string }, id: string) => c.athleteId === id || (c.athleteId === COACH && id === TRAINEE),
}));

const RUN_SUN = uid();
const RUN_MON = uid();
const steps = (metres: number, pace: number) => [{ order: 1, type: 'active', durationType: 'distance', durationValue: metres, targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace }];
const adherenceRow = (o: { date: string; name: string; plannedM: number; actualM: number | null; run?: string; optional?: boolean }) => ({
  date: o.date,
  name: o.name,
  completed: o.actualM != null,
  actual: o.run ? { id: o.run, date: o.date, distance: o.actualM, duration: 3000 } : null,
  distance: { plannedMin: o.plannedM, plannedMax: o.plannedM, actual: o.actualM, status: 'on_target', pct: null },
  duration: { planned: o.plannedM * 0.33, actual: o.actualM != null ? o.actualM * 0.33 : null, estimated: true, status: 'unknown', pct: null },
  pace: { plannedMin: 330, plannedMax: 330, comparedMin: 330, comparedMax: 330, actual: o.actualM != null ? 330 : null, status: 'on_target' },
  score: 1,
  planned: {},
  detail: { workout: { dayOfWeek: 0, name: o.name, steps: steps(o.plannedM, 330), description: null, ...(o.optional ? { optional: true } : {}) }, laps: [], verdict: null, efforts: null },
});
const ROWS = [
  adherenceRow({ date: SUN, name: 'קל 10 ק״מ', plannedM: 10000, actualM: 10000, run: RUN_SUN }),
  adherenceRow({ date: MON, name: 'קל 8 ק״מ', plannedM: 8000, actualM: 6200, run: RUN_MON }),
  adherenceRow({ date: TUE, name: 'קל 6 ק״מ', plannedM: 6000, actualM: null }),
  adherenceRow({ date: THU, name: 'ערב - אופציה', plannedM: 5000, actualM: null, optional: true }),
];
/** What the engine answers: the club's rows, unless a test says otherwise. */
let engineRows: unknown[] = ROWS, engineLoose: unknown[] | null = null;
vi.mock('@/lib/academy/report', () => ({
  computeAcademyWeekAdherence: async () => ({ weekStart: SUN, weekEnd: addDays(SUN, 6), tolerances: {}, athletes: [{ athleteId: TRAINEE, name: 'Shahar', week: { workouts: engineRows, ...(engineLoose ? { unmatched: engineLoose } : {}) } }] }),
}));
let ownWorkouts: Array<{ dayOfWeek: number; name: string; steps: unknown[] }> = [], weekDown = false;
let thresholdSec: number | null = 252;
let basis: { fromClub: boolean; referenceSec: number; drawAtSec: number; scale: number; packsUnclear?: true } = { fromClub: false, referenceSec: 252, drawAtSec: 252, scale: 1 };
vi.mock('@/lib/academy/book-server', () => ({
  loadPlanBasis: async () => basis,
  loadThresholds: async () => ({ [TRAINEE]: thresholdSec }),
  loadTraineeWeeks: async () => { if (weekDown) throw new Error('timeout'); return { [TRAINEE]: { planId: 'own', workouts: ownWorkouts } }; },
  loadClubWeek: async () => null,
  loadShownPacks: async () => ({ refs: { 1: 252, 2: 260, 3: 270 }, versionOf: () => 2 }),
}));

let thread: () => Promise<unknown[]>;
vi.mock('@/lib/stream/server', () => ({
  CHANNEL_TYPE: 'messaging',
  getStreamServerClient: () => ({
    queryChannels: async () => [{ state: { messages: await thread() } }],
  }),
}));

let db: ReturnType<typeof createMemoryDb>;
let failTable: string | null = null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => failingReads(db.client, (t) => t === failTable) }));

// academy_monitoring_v1 (lib/academy/monitoring.ts): off unless a test turns it on; the pain scope
// (lib/feedback/pain.ts staffMaySeePain) is the trainee and their coach here.
let monitoringOn = false, lastSyncOn = false, runsOn = false, sentDateOn = false;
vi.mock('@/lib/features/server', async (orig) => ({
  ...(await orig<typeof import('@/lib/features/server')>()),
  isFeatureEnabled: async (key: string) => (key === 'academy_monitoring_v1' && monitoringOn) || (key === 'coach_trainee_last_sync' && lastSyncOn) || (key === 'coach_runs_without_plan' && runsOn) || (key === 'watch_sent_date' && sentDateOn),
}));
let painScope = (c: { athleteId: string | null }) => (c.athleteId === TRAINEE ? 'owner' : c.athleteId === COACH ? 'staff' : null);
vi.mock('@/lib/feedback/pain-server', async (orig) => ({
  ...(await orig<typeof import('@/lib/feedback/pain-server')>()),
  runnersCallerSeesAsStaff: async (_db: unknown, c: { athleteId: string | null }, ids: string[]) => new Set(painScope(c) === 'staff' ? ids : []),
  callerMaySeePain: async (_db: unknown, c: { athleteId: string | null }) => painScope(c),
}));

const { GET } = await import('@/app/api/academy/week-board/route');
const get = () => GET(new Request(`http://x/api/academy/week-board?athleteId=${TRAINEE}&weekStart=${SUN}`));

const SCHEMA: Record<string, string[]> = {
  athlete_activities: ['id', 'athlete_id', 'garmin_activity_id', 'start_time', 'activity_type', 'distance', 'duration', 'moving_duration', 'average_hr', 'max_hr', 'laps', 'splits', 'source', 'strava_activity_id'],
  academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'excluded_reason', 'status'],
  athlete_wellness: ['athlete_id', 'date', 'resting_hr', 'sleep_seconds'],
  athletes: ['id', 'group_id', 'name', 'academy_coach_id', 'gender', 'is_academy', 'garmin_auth', 'strava_auth', 'garmin_last_sync_at', 'garmin_auth_failed_at', 'strava_last_sync_at', 'strava_auth_failed_at', 'availability', 'availability_set_by', 'availability_since', 'academy_pause_reason'],
  workout_deliveries: ['athlete_id', 'workout_date', 'status', 'plan_id', 'workout_key', 'workout_data'],
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'status', 'parsed_workouts'],
  weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'source'],
  workout_feedback: ['athlete_id', 'garmin_activity_id', 'feel', 'comment', 'difficulty', 'pain', 'pain_detail'],
  academy_trainee_reports: ['athlete_id', 'workout_date', 'activity_id', 'rpe', 'pain', 'pain_area', 'pain_level'],
  pain_reports: ['id', 'athlete_id', 'created_at', 'area', 'side', 'severity', 'effect', 'status', 'seen_at'],
  academy_workout_feedback: ['athlete_id', 'workout_date'],
  activity_loads: ['activity_id', 'athlete_id', 'activity_date', 'load', 'source', 'threshold_sec', 'basis_test_date', 'formula_version', 'computed_at'],
};

const splits = (km: number, pace: number) => Array.from({ length: Math.round(km) }, () => ({ distance: 1000, duration: pace }));
const run = (id: string, date: string, km: number, pace: number, garmin: number | null = null) => ({
  id, athlete_id: TRAINEE, garmin_activity_id: garmin, start_time: `${date}T07:00:00`, activity_type: 'running',
  distance: km * 1000, duration: km * pace, moving_duration: km * pace, average_hr: 150, max_hr: 178, laps: null, splits: splits(km, pace),
});

function seed() {
  db = createMemoryDb({ schema: SCHEMA });
  // A club member who is also a trainee (as Shahar is): the club week is theirs until
  // the coach writes their own. The academy-only case is its own test below.
  db.tables.athletes.push({ id: TRAINEE, group_id: 'club-c', name: 'Shahar', academy_coach_id: COACH, is_academy: true }, { id: COACH, group_id: null, name: 'Sahar Ben Ami', academy_coach_id: null });
  db.tables.academy_tests.push({ id: uid(), athlete_id: TRAINEE, test_date: israelDay(-200), protocol: '30min', duration_sec: 1800, distance_m: 7143, excluded_reason: null, status: 'approved' });
  // 60 days of history (so the load status is ok), every other day, never on the board's days.
  for (let i = 60; i >= 1; i -= 2) {
    const d = israelDay(-i);
    if (d >= SUN && d <= addDays(SUN, 6)) continue;
    db.tables.athlete_activities.push(run(uid(), d, 10, 330));
  }
  // The week: Sunday a faster 10 km (a record), Monday cut to 6.2.
  db.tables.athlete_activities.push(run(RUN_SUN, SUN, 10, 300, 111), run(RUN_MON, MON, 6.2, 340, 222));
  db.tables.workout_feedback.push(
    { athlete_id: TRAINEE, garmin_activity_id: 111, feel: 3, comment: null },
    { athlete_id: TRAINEE, garmin_activity_id: 222, feel: 2, comment: 'קצר בגלל החום' },
  );
  db.tables.academy_workout_feedback.push({ athlete_id: TRAINEE, workout_date: SUN });
}

const as = (athleteId: string, extra: Record<string, unknown> = {}) =>
  caller.mockResolvedValue({ denied: null, caller: { athleteId, isStaff: athleteId !== TRAINEE, isSuperUser: false, role: 'runner', ...extra } });

beforeEach(() => {
  monitoringOn = false;
  lastSyncOn = false;
  runsOn = false; sentDateOn = false;
  failTable = null;
  seed();
  as(TRAINEE);
  thread = async () => [
    { id: 'm1', text: 'איך היה?', workout_date: SUN, created_at: '2026-10-01T10:00:00Z' },
    { id: 'm2', text: 'חם מדי', workout_date: MON, created_at: '2026-10-01T11:00:00Z' },
    // The review card is counted from Postgres, never twice.
    { id: 'm3', text: '', workout_date: SUN, academy_feedback: { type: 'academy_feedback', workout_date: SUN }, created_at: '2026-10-01T12:00:00Z' },
    { id: 'm4', text: 'another week', workout_date: addDays(SUN, -7), created_at: '2026-10-01T13:00:00Z' },
  ];
});

describe('paceOff', () => {
  const off = (actualPace: number | null, ends: [number, number] | null = [330, 360]) =>
    paceOff({ plannedPace: 345, actualPace, ...(ends ? { plannedPaceMin: ends[0], plannedPaceMax: ends[1] } : {}) });
  it('is 0 inside the planned range, and counts from the end that was missed outside it', () => {
    expect([330, 335, 345, 360].map(p => off(p))).toEqual([0, 0, 0, 0]);
    expect(off(326)).toBe(-4);
    expect(off(364)).toBe(4);
  });
  it('without the ends, and with a very narrow range, is 5 seconds around the middle', () => {
    expect([off(340, null), off(350, null)]).toEqual([0, 0]);
    expect(off(335, null)).toBeLessThan(0);
    expect(off(355, null)).toBeGreaterThan(0);
    expect(off(349, [343, 347])).toBe(0);
    expect(off(null)).toBe(0);
  });
});

describe('oneWorkPace', () => {
  const s = (type: string, min?: number, max?: number) => ({ order: 1, type, durationType: 'distance', durationValue: 1000, targetType: min ? 'pace' : 'no_target', targetPaceMinPerKm: min, targetPaceMaxPerKm: max }) as WorkoutStep;
  const set = (...repeatSteps: WorkoutStep[]) => ({ ...s('interval'), repeatCount: 5, repeatSteps }) as WorkoutStep;
  it('one band over the work, whatever the warm-up and the jog ask for', () => {
    expect(oneWorkPace([s('warmup', 330, 360), set(s('interval', 240, 250), s('recovery', 360)), s('interval', 240, 250), s('cooldown', 340)])).toBe(true);
  });
  it('two work paces, 4:00 and 5:00, are not one', () => {
    expect(oneWorkPace([set(s('interval', 240)), s('active', 300)])).toBe(false);
    expect(oneWorkPace([s('active')])).toBe(false);
  });
});

describe('a past day without a run (Tuesday), by what is connected', () => {
  const board = async (over: Record<string, unknown>, runs: 'kept' | 'old') => {
    Object.assign(db.tables.athletes[0], over);
    // `old`: nothing stored in the last 14 days. The week's own two runs stay.
    if (runs === 'old') db.tables.athlete_activities = db.tables.athlete_activities.filter((r) => [RUN_SUN, RUN_MON].includes(r.id as string));
    if (runs === 'old') for (const r of db.tables.athlete_activities) r.start_time = `${israelDay(-14)}T07:00:00`;
    const { workouts } = await (await get()).json();
    return workouts.map((w: { date: string; compliance: { color: string }; excuse?: string }) => [w.date, w.compliance.color, w.excuse ?? null]);
  };
  const graded = [[SUN, 'green', null], [MON, 'yellow', null], [TUE, 'red', null], [THU, 'grey', 'optional']];
  const neutral = [[SUN, 'green', null], [MON, 'yellow', null], [TUE, 'grey', 'noData'], [THU, 'grey', 'optional']];

  it('nothing connected and nothing logged: no data, and the runs that are there are graded', async () => {
    expect(await board({}, 'old')).toEqual(neutral);
  });
  it('nothing connected but logs by hand: graded as before', async () => {
    expect(await board({}, 'kept')).toEqual(graded);
  });
  it('connected and nothing came: graded as before', async () => {
    expect(await board({ garmin_auth: 'x', garmin_last_sync_at: new Date().toISOString() }, 'old')).toEqual(graded);
  });
  it('a watch that stopped is excused from the day it stopped only', async () => {
    const stopped = (n: number) => ({ garmin_auth: 'x', garmin_last_sync_at: new Date(Date.now() - n * 86_400_000).toISOString() });
    expect(await board(stopped(4), 'old')).toEqual(graded);
    expect(await board(stopped(40), 'old')).toEqual(neutral);
  });
  it('a failed read of the connection is not "nothing connected": graded as before', async () => {
    db = { ...db, client: failingReads(db.client, (_t, calls) => calls.some(([m, a]) => m === 'select' && /has_garmin/.test(String(a[0])))) };
    expect(await board({}, 'old')).toEqual(graded);
  });
});

describe('who may read it', () => {
  it('is 403 for a stranger', async () => {
    as(STRANGER);
    expect((await get()).status).toBe(403);
  });
  it('is 200 for the trainee and for their coach', async () => {
    expect((await get()).status).toBe(200);
    as(COACH);
    expect((await get()).status).toBe(200);
  });
});

describe('a week that is written and not out', () => {
  it('the coach hears it, and false is said; the trainee does not, and a failed read is not "none"', async () => {
    const draft = async () => (await (await get()).json()).weekDraft;
    const add = (o: object) => db.tables.weekly_plan_versions.push({ id: uid(), athlete_id: TRAINEE, week_start: SUN, version: 1, state: 'draft', body: { workouts: [] }, ...o });
    add({ athlete_id: null });
    add({ week_start: addDays(SUN, 7) });
    as(COACH);
    expect(await draft()).toBe(false);
    add({ state: 'scheduled' });
    expect(await draft()).toBe(true);
    as(TRAINEE);
    expect(await draft()).toBeUndefined();
    as(COACH);
    failTable = 'weekly_plan_versions';
    try {
      const res = await get();
      expect(res.status).toBe(200);
      expect(await res.json()).not.toHaveProperty('weekDraft');
    } finally { failTable = null; }
  });
});

describe('which week of the trainee\'s own this is, for a copy over it', () => {
  it('the coach gets it, and it changes with the steps; the trainee does not', async () => {
    const version = async () => (await (await get()).json()).weekVersion;
    try {
      expect(await version()).toBeUndefined();
      as(COACH);
      expect(await version()).toBe('');
      ownWorkouts = [{ dayOfWeek: 2, name: 'x', steps: [] }];
      const one = await version();
      expect(one).toMatch(/^2:[0-9a-f]{12}$/);
      ownWorkouts = [{ dayOfWeek: 2, name: 'x', steps: [{ order: 1 }] }];
      expect(await version()).not.toBe(one);
      weekDown = true;
      expect((await get()).status).toBe(500);
    } finally { ownWorkouts = []; weekDown = false; }
  });
});

describe("the club's week when the packs are not clear", () => {
  it('has its sessions and what was run, and no planned pace, time or ⚡', async () => {
    const before = await (await get()).json();
    expect(before.workouts[0].plannedPace).toBe(330);
    expect(before.workouts[2].plannedLoad).toBeGreaterThan(0);
    const was = basis;
    basis = { fromClub: true, referenceSec: 252, drawAtSec: 252, scale: 1, packsUnclear: true };
    try {
      const body = await (await get()).json();
      expect(body.workouts).toHaveLength(before.workouts.length);
      body.workouts.forEach((w: any, i: number) => {
        expect(w).toMatchObject({ plannedPace: null, plannedSec: null, plannedLoad: null });
        expect([w.plannedM, w.actualM, w.actualPace, w.compliance.color]).toEqual([before.workouts[i].plannedM, before.workouts[i].actualM, before.workouts[i].actualPace, before.workouts[i].compliance.color]);
      });
      expect(JSON.stringify(body.workouts)).not.toMatch(/targetPaceM|plannedPaceM/);
      expect(body.thresholdSec).toBe(252);
    } finally { basis = was; }
  });
});

describe('a note that came with a pain', () => {
  it('is for whoever may see the pain; any other note stays', async () => {
    const note = async () => (await (await get()).json()).workouts.find((w: { date: string }) => w.date === MON).comment;
    const fb = db.tables.workout_feedback.find((f) => f.garmin_activity_id === 222)!;
    fb.pain = true;
    as(COACH);
    expect(await note()).toBe('קצר בגלל החום');
    const before = painScope;
    painScope = () => null;
    try {
      expect(await note()).toBeNull();
      fb.pain = false;
      expect(await note()).toBe('קצר בגלל החום');
    } finally { painScope = before; }
  });
});

describe('the v2 week', () => {
  it('keeps every field the coach\'s screen reads', async () => {
    const body = await (await get()).json();
    expect(body).toMatchObject({ weekStart: SUN, athlete: { id: TRAINEE, name: 'Shahar' }, coachName: 'Sahar Ben Ami', thresholdSec: 252, fromClub: false });
    // The optional evening (5 km) is neither a planned session nor planned km (issue 13).
    expect(body.totals).toMatchObject({ plannedCount: 3, doneCount: 2, plannedKm: 24, doneKm: 16.2 });
    for (const w of body.workouts) {
      expect(w).toEqual(expect.objectContaining({
        date: expect.any(String), dayOfWeek: expect.any(Number), name: expect.any(String), compliance: expect.any(Object),
        plannedM: expect.any(Number), onWatch: false, steps: expect.any(Array),
      }));
    }
  });

  it('"on the watch" is the shown workout\'s delivery only — the same rule as the trainee\'s home', async () => {
    const OWN = uid();
    const CLUB = uid();
    db.tables.weekly_plans.push(
      { id: OWN, coach_id: COACH_ID, athlete_id: TRAINEE, week_start_date: SUN, status: 'pushed' },
      { id: CLUB, coach_id: COACH_ID, athlete_id: null, week_start_date: SUN, status: 'pushed' },
    );
    db.tables.workout_deliveries.push(
      // Sunday: his own plan's workout reached the watch.
      { athlete_id: TRAINEE, workout_date: SUN, status: 'success', plan_id: OWN, workout_key: null },
      // Monday: only the club's — it is not the workout this board shows him.
      { athlete_id: TRAINEE, workout_date: MON, status: 'success', plan_id: CLUB, workout_key: null },
      // Tuesday: a day session — also not his personal workout.
      { athlete_id: TRAINEE, workout_date: TUE, status: 'success', plan_id: null, workout_key: `day:${TUE}` },
    );
    const body = await (await get()).json();
    expect(body.workouts.map((w: { date: string; onWatch: boolean }) => [w.date, w.onWatch])).toEqual([[SUN, true], [MON, false], [TUE, false], [THU, false]]);
  });

  it('`watch_sent_date`: when it was sent, by our own row; off, the same answer and the same read', async () => {
    const OWN = uid();
    db.tables.weekly_plans.push({ id: OWN, coach_id: COACH_ID, athlete_id: TRAINEE, week_start_date: SUN, status: 'pushed' });
    const row = (date: string, at: string | undefined, status = 'success') => ({ athlete_id: TRAINEE, workout_date: date, status, plan_id: OWN, workout_key: null, ...(at ? { created_at: at } : {}) });
    db.tables.workout_deliveries.push(row(SUN, '2026-10-09T10:00:00Z'), row(SUN, '2026-10-10T10:00:00+00:00'), row(MON, undefined), row(TUE, '2026-10-09T10:00:00Z', 'failed'));
    const off = await (await get()).json(); // this table has no created_at here: asked for, it would be no deliveries at all
    expect(off.workouts.map((w: { onWatch: boolean }) => w.onWatch)).toEqual([true, true, false, false]);
    expect(JSON.stringify(off)).not.toContain('sentAt');
    if (process.env.OFF_ANSWER) (await import('node:fs')).writeFileSync(`${process.env.OFF_ANSWER}.board`, JSON.stringify(off).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'id'));
    sentDateOn = true;
    const had = SCHEMA.workout_deliveries;
    SCHEMA.workout_deliveries = [...had, 'created_at'];
    try {
      const on = await (await get()).json();
      expect(on.workouts.map((w: { sentAt?: string }) => w.sentAt)).toEqual(['2026-10-10T10:00:00.000Z', undefined, undefined, undefined]);
      expect({ ...on, workouts: on.workouts.map(({ sentAt: _at, ...w }: { sentAt?: string }) => w) }).toEqual(off);
    } finally { SCHEMA.workout_deliveries = had; }
  });

  it("their own week was taken back: the club's workout is the shown one, and its delivery counts", async () => {
    const [OWN, CLUB] = [uid(), uid()];
    db.tables.weekly_plans.push(
      { id: OWN, coach_id: COACH_ID, athlete_id: TRAINEE, week_start_date: SUN, status: 'draft' },
      { id: CLUB, coach_id: COACH_ID, athlete_id: null, week_start_date: SUN, status: 'pushed' },
    );
    db.tables.weekly_plan_versions.push({ id: uid(), plan_id: OWN, state: 'unpublished', week_start: SUN, athlete_id: TRAINEE, published_at: `${SUN}T00:00:00Z`, source: null });
    db.tables.workout_deliveries.push(
      { athlete_id: TRAINEE, workout_date: SUN, status: 'success', plan_id: OWN, workout_key: null },
      { athlete_id: TRAINEE, workout_date: MON, status: 'success', plan_id: CLUB, workout_key: null },
    );
    const body = await (await get()).json();
    expect(body.workouts.map((w: { onWatch: boolean }) => w.onWatch)).toEqual([false, true, false, false]);
  });

  it('prices every run and every planned session; the totals are the week\'s', async () => {
    const body = await (await get()).json();
    const [sun, mon, tue, thu] = body.workouts;
    expect(sun.load).toBeGreaterThan(0);
    expect(mon.load).toBeGreaterThan(0);
    expect(tue.load).toBeNull();
    for (const w of body.workouts) expect(w.plannedLoad).toBeGreaterThan(0);
    expect(body.totals.doneLoad).toBe(sun.load + mon.load);
    // The optional evening run is priced but not part of the week's plan.
    expect(thu.optional).toBe(true);
    const sum = sun.plannedLoad + mon.plannedLoad + tue.plannedLoad;
    expect(Math.abs(body.totals.plannedLoad - sum)).toBeLessThanOrEqual(1);
    expect(body.loadOk).toBe(true);
    // Priced on the way, and stored.
    expect(db.tables.activity_loads.length).toBeGreaterThan(20);
  });

  it('a club week is priced in the trainee\'s paces, not the lane\'s', async () => {
    const own = await (await get()).json();
    // The lane writes its paces for a 4:12 threshold; this trainee's is 5:02 (× 1.2).
    basis = { fromClub: true, referenceSec: 252, drawAtSec: 302, scale: 302 / 252 };
    try {
      const club = await (await get()).json();
      expect(club.fromClub).toBe(true);
      // Restated, the same session is slower: a lower intensity, so less ⚡ per km.
      expect(club.workouts[0].plannedLoad).toBeLessThan(own.workouts[0].plannedLoad);
    } finally {
      basis = { fromClub: false, referenceSec: 252, drawAtSec: 252, scale: 1 };
    }
  });

  it('a pace planned as a range comes with its two ends; one pace, or no test, sends none', async () => {
    const { pace, detail } = ROWS[0];
    const before = { ...pace };
    const stepsBefore = detail.workout.steps;
    const ends = async () => {
      const [sun, mon] = (await (await get()).json()).workouts;
      expect(mon).not.toHaveProperty('plannedPaceMin');
      expect(mon).not.toHaveProperty('plannedPaceMax');
      return [sun.plannedPaceMin, sun.plannedPace, sun.plannedPaceMax];
    };
    try {
      Object.assign(pace, { plannedMin: 330, plannedMax: 360, comparedMin: 330, comparedMax: 360 });
      const step = (min: number, max: number) => ({ ...stepsBefore[0], targetPaceMinPerKm: min, targetPaceMaxPerKm: max });
      detail.workout.steps = [step(330, 360)];
      expect(await ends()).toEqual([330, 345, 360]);
      // Two work paces, 5:30 and 6:00: the band runs from one to the other, and nobody asked for 5:45.
      detail.workout.steps = [step(330, 330), step(360, 360)];
      expect(await ends()).toEqual([undefined, 345, undefined]);
      detail.workout.steps = [step(330, 360)];
      // A club week: the ends move with the middle to the trainee's own paces.
      basis = { fromClub: true, referenceSec: 252, drawAtSec: 302, scale: 302 / 252 };
      expect(await ends()).toEqual([395, 413, 431]);
      thresholdSec = null;
      expect(await ends()).toEqual([undefined, null, undefined]);
    } finally {
      Object.assign(pace, before);
      detail.workout.steps = stepsBefore;
      basis = { fromClub: false, referenceSec: 252, drawAtSec: 252, scale: 1 };
      thresholdSec = 252;
    }
  });

  it('a range the coach wrote comes with its two ends; the ends of the time wait for a test, as the time does', async () => {
    const { distance, duration } = ROWS[0];
    const before = [{ ...distance }, { ...duration }];
    const sunday = async () => (await (await get()).json()).workouts[0];
    try {
      Object.assign(distance, { plannedMin: 8000, plannedMax: 13_000, written: true });
      Object.assign(duration, { planned: 2400, plannedMax: 3600, estimated: false, written: true });
      expect(await sunday()).toMatchObject({ plannedMinM: 8000, plannedMaxM: 13_000, plannedMinSec: 2400, plannedMaxSec: 3600 });
      thresholdSec = null;
      const sun = await sunday();
      expect(sun).toMatchObject({ plannedMinM: 8000, plannedMaxM: 13_000, plannedSec: null });
      expect(sun).not.toHaveProperty('plannedMinSec');
      expect(sun).not.toHaveProperty('plannedMaxSec');
    } finally {
      for (const [now, was] of [[distance, before[0]], [duration, before[1]]] as Array<[Record<string, unknown>, object]>) {
        for (const k of Object.keys(now)) if (!(k in was)) delete now[k];
        Object.assign(now, was);
      }
      thresholdSec = 252;
    }
  });

  it('says how the cut run went, and in the trainee\'s own words', async () => {
    const body = await (await get()).json();
    const [sun, mon, tue] = body.workouts;
    expect(sun.compliance.color).toBe('green');
    expect(sun.offLine).toBeNull();
    expect(mon.compliance).toMatchObject({ color: 'yellow', caret: 'down' });
    expect(mon.offLine).toEqual({ caret: 'down', unit: 'km', actual: '6.2', planned: '8' });
    expect(mon.comment).toBe('קצר בגלל החום');
    expect(tue.compliance.color).toBe('red');
  });

  it('marks only what is true: feel, comments (review + thread), a record', async () => {
    const body = await (await get()).json();
    const [sun, mon, tue] = body.workouts;
    expect(sun.marks).toEqual({ feel: 3, comments: 2, pr: expect.any(String) });
    expect(mon.marks).toEqual({ feel: 2, comments: 1 });
    expect(tue.marks).toEqual({});
  });

  it('with Stream down, the comments are the coach\'s reviews alone, and the week still answers', async () => {
    thread = async () => { throw new Error('stream down'); };
    const res = await get();
    expect(res.status).toBe(200);
    const [sun, mon] = (await res.json()).workouts;
    expect(sun.marks.comments).toBe(1);
    expect(mon.marks.comments).toBeUndefined();
  });

  it('the days with nothing planned come back as rest rows', async () => {
    const body = await (await get()).json();
    expect(body.pastDaysStay).toBe(true); // the watch page asks before it sends a week again
    expect(body.restDays).toEqual([addDays(SUN, 3), addDays(SUN, 5), addDays(SUN, 6)].map(date => ({ date, rest: true })));
  });

  it('no week of their own: a run that two of the club\'s workouts took, and that is in the engine\'s own list too, is there once', async () => {
    const taken = { id: RUN_MON, date: MON, distance: 6200, duration: 3100, movingDuration: 3000 };
    const own = uid();
    try {
      db.tables.athletes[0].group_id = null;
      engineRows = [ROWS[1], { ...ROWS[1], date: TUE, actual: taken }, ROWS[2]];
      engineLoose = [{ id: own, date: THU, distance: 4000, duration: 1200, movingDuration: null }, taken];
      const body = await (await get()).json();
      expect(body.workouts).toEqual([]);
      expect(body.unplanned.map((u: { activityId: string; date: string; distanceM: number }) => [u.activityId, u.date, u.distanceM])).toEqual([[RUN_MON, MON, 6200], [own, THU, 4000]]);
      expect(body.totals).toMatchObject({ doneKm: 10.2, plannedKm: 0, plannedCount: 0, doneCount: 0 });
    } finally { engineRows = ROWS; engineLoose = null; }
  });
  it('an academy-only trainee (no club group) never gets the club week as theirs', async () => {
    db.tables.athletes.find(a => a.id === TRAINEE)!.group_id = null;
    const body = await (await get()).json();
    expect(body.workouts).toEqual([]);
    expect(body.totals).toMatchObject({ plannedCount: 0, plannedKm: 0 });
  });

  it('a race that staff wrote is not a week their coach planned, and its delivery is not the shown workout\'s', async () => {
    const RACE = uid();
    db.tables.weekly_plans.push({ id: RACE, coach_id: COACH_ID, athlete_id: TRAINEE, week_start_date: SUN, status: 'draft', parsed_workouts: { manual: true, workouts: [] } });
    db.tables.workout_deliveries.push({ athlete_id: TRAINEE, workout_date: SUN, status: 'success', plan_id: RACE, workout_key: null });
    expect((await (await get()).json()).workouts[0].onWatch).toBe(false);
    db.tables.athletes.find(a => a.id === TRAINEE)!.group_id = null;
    expect((await (await get()).json()).workouts).toEqual([]);
    db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: TRAINEE, week_start_date: SUN, status: 'partial', parsed_workouts: { workouts: [] } });
    expect((await (await get()).json()).workouts).toHaveLength(4);
  });

  it('under view-as stores nothing', async () => {
    as(TRAINEE, { viewingAsBy: 'admin@club' });
    const body = await (await get()).json();
    expect(body.workouts[0].load).toBeGreaterThan(0);
    expect(db.log.some(l => l.op === 'upsert')).toBe(false);
  });

  it('without migration 142 the week still has its ⚡, and writes nothing', async () => {
    const { activity_loads: _gone, ...rest } = SCHEMA;
    const rows = db.tables;
    db = createMemoryDb({ schema: rest });
    for (const t of Object.keys(rest)) db.tables[t].push(...rows[t]);
    const body = await (await get()).json();
    expect(body.workouts[0].load).toBeGreaterThan(0);
    expect(db.log.some(l => l.op !== 'select')).toBe(false);
  });
});

describe('monitoring: RPE and pain on the rows (academy_monitoring_v1)', () => {
  const seedMonitoring = () => {
    // Sunday: the self-report says 7, the questionnaire 9 — the self-report wins.
    db.tables.workout_feedback.find(f => f.garmin_activity_id === 111)!.difficulty = 9;
    // Monday: no self-report; the questionnaire's 6, and its pain.
    Object.assign(db.tables.workout_feedback.find(f => f.garmin_activity_id === 222)!, { difficulty: 6, pain: true, pain_detail: 'ברך' });
    db.tables.academy_trainee_reports.push(
      { athlete_id: TRAINEE, workout_date: SUN, rpe: 7, pain: false, pain_area: null, pain_level: null },
      // Wednesday is a rest day: a self-report with pain still shows.
      { athlete_id: TRAINEE, workout_date: addDays(SUN, 3), rpe: 3, pain: true, pain_area: 'shin', pain_level: 4 },
    );
    db.tables.pain_reports.push(
      { id: 'pr-tue', athlete_id: TRAINEE, created_at: `${TUE}T09:00:00Z`, area: 'knee', side: 'left', severity: 6, effect: 'stopped', status: 'open', seen_at: null },
      { id: 'pr-gone', athlete_id: TRAINEE, created_at: `${TUE}T10:00:00Z`, area: 'hip', side: null, severity: 3, effect: 'none', status: 'withdrawn', seen_at: null },
    );
  };

  it('flag off: no rpe or pain key anywhere, and no monitoring read', async () => {
    seedMonitoring();
    const body = await (await get()).json();
    for (const w of body.workouts) {
      expect(w).not.toHaveProperty('rpe');
      expect(w).not.toHaveProperty('pain');
    }
    for (const d of body.restDays) expect(d).toEqual({ date: d.date, rest: true });
    expect(db.log.some(l => l.table === 'academy_trainee_reports' || l.table === 'pain_reports')).toBe(false);
  });

  it('flag on, for the coach: each day its RPE (self-report first) and pain', async () => {
    monitoringOn = true;
    seedMonitoring();
    as(COACH);
    const body = await (await get()).json();
    const [sun, mon, tue, thu] = body.workouts;
    expect(sun.rpe).toEqual({ value: 7, source: 'report' });
    expect(sun.pain).toBeNull();
    expect(mon.rpe).toEqual({ value: 6, source: 'feedback' });
    expect(mon.pain).toEqual({ reported: true, level: null, area: 'ברך', reports: [] });
    expect(tue.rpe).toBeNull();
    expect(tue.pain).toEqual({ reported: false, level: null, area: null, reports: [{ id: 'pr-tue', area: 'knee', side: 'left', severity: 6, effect: 'stopped', status: 'open' }] });
    expect(thu.rpe).toBeNull();
    const wed = body.restDays.find((d: { date: string }) => d.date === addDays(SUN, 3));
    expect(wed).toEqual({ date: addDays(SUN, 3), rest: true, rpe: { value: 3, source: 'report' }, pain: { reported: true, level: 4, area: 'shin', reports: [] } });
    // Reading is not seeing: nothing is stamped.
    expect(db.log.some(l => l.op !== 'select' && (l.table === 'pain_reports' || l.table === 'academy_trainee_reports'))).toBe(false);
  });

  it('flag on, for the trainee: none of it, their own read is as before (owner 22.12: staff only)', async () => {
    monitoringOn = true;
    seedMonitoring();
    const body = await (await get()).json();
    for (const w of body.workouts) for (const k of ['rpe', 'pain']) expect(w).not.toHaveProperty(k);
    expect(db.log.some(l => l.table === 'academy_trainee_reports' || l.table === 'pain_reports')).toBe(false);
  });

  it('flag on, but outside the pain scope (an academy manager on a club runner): no new keys', async () => {
    monitoringOn = true;
    seedMonitoring();
    as(COACH);
    painScope = () => null;
    try {
      const body = await (await get()).json();
      expect(body.workouts[0]).not.toHaveProperty('rpe');
      expect(body.workouts[0]).not.toHaveProperty('pain');
    } finally {
      painScope = (c) => (c.athleteId === TRAINEE ? 'owner' : c.athleteId === COACH ? 'staff' : null);
    }
  });

  it('flag on, not an academy trainee (an admin on a club runner): no new keys', async () => {
    monitoringOn = true;
    seedMonitoring();
    db.tables.athletes.find(a => a.id === TRAINEE)!.is_academy = false;
    as(COACH);
    const body = await (await get()).json();
    expect(body.workouts[0]).not.toHaveProperty('rpe');
  });

  it('flag on, a stranger is still 403', async () => {
    monitoringOn = true;
    as(STRANGER);
    expect((await get()).status).toBe(403);
  });

  it('pain reports not read: the rest stands and the week says so', async () => {
    monitoringOn = true;
    seedMonitoring();
    as(COACH);
    expect(await (await get()).json()).not.toHaveProperty('monitoringMissing');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    failTable = 'pain_reports';
    try {
      const body = await (await get()).json();
      expect(body.monitoringMissing).toBe(true);
      expect(body.workouts[0].rpe).toEqual({ value: 7, source: 'report' });
    } finally {
      failTable = null;
    }
  });

  it.each(['workout_deliveries', 'weekly_plans', 'athletes'])('%s not read: an error, not a week that is not on the watch', async (table) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    as(COACH);
    failTable = table;
    try {
      expect((await get()).status).toBe(500);
    } finally {
      failTable = null;
    }
    expect((await get()).status).toBe(200);
  });

  it('without migrations 188 / 191 the week answers, with nothing reported', async () => {
    monitoringOn = true;
    const { academy_trainee_reports: _a, pain_reports: _p, ...rest } = SCHEMA;
    const rows = db.tables;
    db = createMemoryDb({ schema: rest });
    for (const t of Object.keys(rest)) db.tables[t].push(...rows[t]);
    as(COACH);
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).not.toHaveProperty('monitoringMissing');
    const [sun] = body.workouts;
    expect(sun.rpe).toBeNull();
    expect(sun.pain).toBeNull();
  });
});

describe('R119-11: marks that were not read', () => {
  it('all read: no mark of it', async () => {
    const body = await (await get()).json();
    expect(body).not.toHaveProperty('marksMissing');
    expect(body).not.toHaveProperty('otherMarksMissing');
  });

  // An installed app says `marksMissing` as "some of the week's reports did not load": only what the trainee said may set it.
  it.each([
    ['academy_workout_feedback', undefined, true],
    ['workout_feedback', true, undefined],
  ])('%s not read: the week stands, and says which marks', async (table, reports, other) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    failTable = table;
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect([body.marksMissing, body.otherMarksMissing]).toEqual([reports, other]);
    expect(body.otherMarksParts).toEqual(other ? ['reviews'] : undefined);
    expect(body.workouts).toHaveLength(ROWS.length);
  });
});

describe('a break with days, at the top of the board', () => {
  it('the trainee and their coach get the kind; staff outside the pain scope get the days', async () => {
    const [from, until] = [israelDay(-1), israelDay(3)];
    Object.assign(db.tables.athletes[0], { availability: 'paused', academy_pause_reason: JSON.stringify({ break: 'mild_illness', from, until }) });
    const days = { availability: 'paused', availabilityFrom: from, availabilityUntil: until };
    expect(await (await get()).json()).toMatchObject({ ...days, breakType: 'mild_illness' });
    as(COACH);
    expect(await (await get()).json()).toMatchObject({ ...days, breakType: 'mild_illness' });
    const was = painScope;
    painScope = () => null;
    const board = await (await get()).json();
    painScope = was;
    expect(board).toMatchObject(days);
    expect(board).not.toHaveProperty('breakType');
  });
});

describe('what was said of a run with no planned workout (`coach_runs_without_plan`)', () => {
  type Loose = { activityId: string; feel?: number; comment?: string; rpe?: unknown; pain?: unknown };
  const loose = async (): Promise<Loose[]> => (await (await get()).json()).unplanned;
  const SAID = ['feel', 'comment', 'rpe', 'pain'];
  const EXTRA = uid();
  beforeEach(() => {
    // No group and no week of their own: every run of the week is a run with no workout.
    db.tables.athletes[0].group_id = null;
    db.tables.athlete_activities.push(run(EXTRA, THU, 4, 330, 333));
    Object.assign(db.tables.workout_feedback.find((f) => f.garmin_activity_id === 222)!, { difficulty: 6, pain: true, pain_detail: 'ברך' });
    db.tables.academy_trainee_reports.push({ athlete_id: TRAINEE, workout_date: SUN, activity_id: RUN_SUN, rpe: 8, pain: true, pain_area: 'shin', pain_level: 5 });
    engineLoose = [{ id: EXTRA, date: THU, distance: 4000, duration: 1320, movingDuration: null }];
  });
  afterEach(() => { engineLoose = null; });

  it('off: the coach gets the run and nothing that was said of it', async () => {
    monitoringOn = true;
    as(COACH);
    for (const u of await loose()) for (const k of SAID) expect(u).not.toHaveProperty(k);
  });

  it('on: feel, note, effort and pain by the questionnaire of that run; a run with nothing said has no new field', async () => {
    monitoringOn = runsOn = true;
    as(COACH);
    const by = new Map((await loose()).map((u) => [u.activityId, u]));
    expect(by.get(RUN_MON)).toMatchObject({ feel: 2, comment: 'קצר בגלל החום', rpe: { value: 6, source: 'feedback' }, pain: { reported: true, level: null, area: 'ברך', reports: [] } });
    for (const k of SAID) expect(by.get(EXTRA)).not.toHaveProperty(k);
    // The academy's own daily report in a week with no plan is on no screen of the coach's today, so it is not here either.
    expect(by.get(RUN_SUN)).toMatchObject({ feel: 3 });
    expect(by.get(RUN_SUN)).not.toHaveProperty('rpe');
    expect(by.get(RUN_SUN)).not.toHaveProperty('pain');
  });

  it('on, without the monitoring switch: no effort and no pain', async () => {
    runsOn = true;
    as(COACH);
    const mon = (await loose()).find((u) => u.activityId === RUN_MON)!;
    expect(mon).toMatchObject({ feel: 2, comment: 'קצר בגלל החום' });
    expect(mon).not.toHaveProperty('rpe');
    expect(mon).not.toHaveProperty('pain');
  });

  it('on: nothing for the trainee, outside the pain scope, or of somebody who is not a trainee', async () => {
    monitoringOn = runsOn = true;
    const none = async () => { for (const u of await loose()) for (const k of SAID) expect(u).not.toHaveProperty(k); };
    await none();
    as(COACH);
    const was = painScope;
    painScope = () => null;
    try { await none(); } finally { painScope = was; }
    db.tables.athletes[0].is_academy = false;
    await none();
  });

  it('on: the planned rows, the totals and the rest days are as they were', async () => {
    monitoringOn = true;
    db.tables.athletes[0].group_id = 'club-c';
    as(COACH);
    const { unplanned: _a, ...before } = await (await get()).json();
    runsOn = true;
    const { unplanned: _b, ...after } = await (await get()).json();
    expect(after).toEqual(before);
  });
});

describe('when data last arrived (`coach_trainee_last_sync`)', () => {
  const at = '2026-10-01T05:10:00.000Z', older = '2026-09-20T05:10:00.000Z';
  it('the coach reads it only while it is on, the trainee never', async () => {
    Object.assign(db.tables.athletes[0], { garmin_auth: 'x', garmin_last_sync_at: at, strava_auth: 'y', strava_last_sync_at: older });
    as(COACH);
    expect(await (await get()).json()).not.toHaveProperty('lastSync');
    lastSyncOn = true;
    expect((await (await get()).json()).lastSync).toEqual({ provider: 'garmin', at });
    as(TRAINEE);
    expect(await (await get()).json()).not.toHaveProperty('lastSync');
  });
  it('a provider no longer connected does not count; nothing connected is null', async () => {
    lastSyncOn = true;
    as(COACH);
    Object.assign(db.tables.athletes[0], { garmin_auth: null, garmin_last_sync_at: at, strava_auth: 'y', strava_last_sync_at: older });
    expect((await (await get()).json()).lastSync).toEqual({ provider: 'strava', at: older });
    Object.assign(db.tables.athletes[0], { strava_auth: null });
    expect((await (await get()).json()).lastSync).toBeNull();
  });
  it('is said also in a week with no plan and no runs, beside the feed that stopped', async () => {
    lastSyncOn = true;
    as(COACH);
    Object.assign(db.tables.athletes[0], { group_id: null, garmin_auth: 'x', garmin_last_sync_at: older, garmin_auth_failed_at: at });
    const body = await (await GET(new Request(`http://x/api/academy/week-board?athleteId=${TRAINEE}`))).json();
    expect(body.workouts).toEqual([]);
    expect(body.lastSync).toEqual({ provider: 'garmin', at: older });
    expect(body.feedGap).toMatchObject({ kind: 'failed', provider: 'garmin' });
  });
});
