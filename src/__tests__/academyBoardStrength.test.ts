import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * FX-1 contract, the board half: GET /api/academy/week-board rows (the trainee's week board and the coach's
 * M7 month, which reads the same weeks) carry the same optional fields as GET /api/academy/me rows — `kind`,
 * and on a strength row closed by a logged strength session `strengthActivityId` + `strengthDurationSec` —
 * through the one helper (lib/academy/strength-rows-server.ts), gated on the CALLER's strength_training flag.
 * Who may read the week is unchanged (`mayCoach`). Additive: no strength = no id fields.
 */

const TRAINEE = uid();
const COACH = uid();
const STRANGER = uid();
const SUN = '2026-11-01';
const add = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const MON = add(SUN, 1), TUE = add(SUN, 2), WED = add(SUN, 3), THU = add(SUN, 4);

const caller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: () => caller(), requireCallerForAthlete: () => caller() }));
vi.mock('@/lib/academy/pairing-server', () => ({
  mayCoach: async (c: { athleteId: string }, id: string) => c.athleteId === id || (c.athleteId === COACH && id === TRAINEE),
}));
const strengthOn = vi.fn(async (_who: string | null | undefined) => true);
vi.mock('@/lib/features/server', () => ({
  isFeatureEnabled: (f: string, who: string | null | undefined) => (f === 'strength_training' ? strengthOn(who) : Promise.resolve(false)),
}));

const row = (date: string, name: string, plannedM: number, done = false) => ({
  date, name, completed: done, actual: null,
  distance: { plannedMin: plannedM, plannedMax: plannedM, actual: null, status: 'unknown', pct: null },
  duration: { planned: null, actual: null, estimated: true, status: 'unknown', pct: null },
  pace: { plannedMin: null, plannedMax: null, comparedMin: null, comparedMax: null, actual: null, status: 'unknown' },
  score: 0, planned: {},
  detail: { workout: { dayOfWeek: 0, name, steps: [], description: null }, laps: [], verdict: null, efforts: null },
});
let ROWS = [row(MON, 'ריצה קלה 8 ק״מ', 8000), row(TUE, 'אימון כוח', 0), row(THU, 'אימון כוח', 0)];
vi.mock('@/lib/academy/report', () => ({
  computeAcademyWeekAdherence: async () => ({ weekStart: SUN, weekEnd: add(SUN, 6), tolerances: {}, athletes: [{ athleteId: TRAINEE, name: 'Noa', week: { workouts: ROWS } }] }),
  extractWorkouts: () => [],
}));
vi.mock('@/lib/academy/book-server', () => ({
  loadPlanBasis: async () => ({ fromClub: false, referenceSec: 252, drawAtSec: 252, scale: 1 }),
  loadThresholds: async () => ({ [TRAINEE]: 252 }),
  loadClubWeek: async () => null,
  loadShownPacks: async () => ({ refs: { 1: 252, 2: 260, 3: 270 }, versionOf: () => 2 }),
  loadTraineeWeeks: async () => ({}),
  loadTrainees: async () => [],
}));
vi.mock('@/lib/stream/server', () => ({ CHANNEL_TYPE: 'messaging', getStreamServerClient: () => ({ queryChannels: async () => [] }) }));

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { GET } = await import('@/app/api/academy/week-board/route');
const get = () => GET(new Request(`http://x/api/academy/week-board?athleteId=${TRAINEE}&weekStart=${SUN}`));

const SCHEMA: Record<string, string[]> = {
  athlete_activities: ['id', 'athlete_id', 'garmin_activity_id', 'start_time', 'activity_type', 'distance', 'duration', 'moving_duration', 'average_hr', 'max_hr', 'laps', 'splits', 'source', 'strava_activity_id'],
  academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'excluded_reason', 'status'],
  athlete_wellness: ['athlete_id', 'date', 'resting_hr', 'sleep_seconds'],
  athletes: ['id', 'group_id', 'name', 'academy_coach_id', 'gender'],
  workout_deliveries: ['athlete_id', 'workout_date', 'status', 'plan_id', 'workout_key', 'workout_data'],
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'status', 'parsed_workouts'],
  workout_feedback: ['athlete_id', 'garmin_activity_id', 'feel', 'comment'],
  academy_workout_feedback: ['athlete_id', 'workout_date'],
  activity_loads: ['activity_id', 'athlete_id', 'activity_date', 'load', 'source', 'threshold_sec', 'basis_test_date', 'formula_version', 'computed_at'],
};
const STR = uid();
const strength = (id: string, date: string, sec: number, who = TRAINEE) => ({
  id, athlete_id: who, garmin_activity_id: null, start_time: `${date}T07:00:00`, activity_type: 'strength_training',
  distance: 0, duration: sec, moving_duration: sec, average_hr: null, max_hr: null, laps: null, splits: null,
});

const as = (athleteId: string) =>
  caller.mockResolvedValue({ denied: null, caller: { athleteId, isStaff: athleteId !== TRAINEE, isSuperUser: false, role: 'runner' } });

beforeEach(() => {
  db = createMemoryDb({ schema: SCHEMA });
  db.tables.athletes.push({ id: TRAINEE, group_id: 'club-c', name: 'Noa', academy_coach_id: COACH }, { id: COACH, group_id: null, name: 'Coach', academy_coach_id: null });
  // Tuesday's strength is done the day after (Wednesday) — the planned-day-or-next rule. Thursday's is not done.
  // Another athlete's strength session on Thursday never closes this trainee's day.
  db.tables.athlete_activities.push(strength(STR, WED, 2892), strength(uid(), THU, 1800, STRANGER));
  ROWS = [row(MON, 'ריצה קלה 8 ק״מ', 8000), row(TUE, 'אימון כוח', 0), row(THU, 'אימון כוח', 0)];
  strengthOn.mockClear();
  strengthOn.mockImplementation(async () => true);
  as(TRAINEE);
});

const byDate = async () => {
  const body = await (await get()).json();
  return new Map<string, Record<string, unknown>>((body.workouts as Array<Record<string, unknown>>).map((w) => [w.date as string, w]));
};

describe('week-board strength rows', () => {
  it('a done strength row carries its session id + length; a not-done one only its kind; a run row no id', async () => {
    const w = await byDate();
    expect(w.get(TUE)).toMatchObject({ kind: 'strength', strengthActivityId: STR, strengthDurationSec: 2892 });
    expect(w.get(THU)?.kind).toBe('strength');
    expect(w.get(THU)).not.toHaveProperty('strengthActivityId');
    expect(w.get(MON)).not.toHaveProperty('strengthActivityId');
    expect(w.get(MON)?.kind).not.toBe('strength');
  });

  it('the coach reads their trainee the same (scope unchanged), gated on the coach\'s own flag', async () => {
    as(COACH);
    expect((await byDate()).get(TUE)).toMatchObject({ strengthActivityId: STR });
    expect(strengthOn).toHaveBeenCalledWith(COACH);
  });

  it('a stranger is still 403', async () => {
    as(STRANGER);
    expect((await get()).status).toBe(403);
  });

  it('strength_training off for the caller = no id fields (kind stays)', async () => {
    strengthOn.mockImplementation(async () => false);
    const w = await byDate();
    expect(w.get(TUE)?.kind).toBe('strength');
    expect(w.get(TUE)).not.toHaveProperty('strengthActivityId');
  });

  it('a week with no strength row never reads strength sessions or the flag', async () => {
    ROWS = [row(MON, 'ריצה קלה 8 ק״מ', 8000)];
    const w = await byDate();
    expect(w.get(MON)).not.toHaveProperty('strengthActivityId');
    expect(strengthOn).not.toHaveBeenCalled();
  });
});
