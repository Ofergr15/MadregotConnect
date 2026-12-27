import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { qualityOfRun, qualityPace, qualityPeriods, qualityWeeksParam, type QualityRun } from '@/lib/profile/quality-pace';
import { classifyWorkout } from '@/lib/plans/session-summary';
import { addDaysToDateStr, israelToday } from '@/lib/utils';

/** Profile v5, התקדמות "קצב איכות": pace of the plan's quality blocks per week / month (HANDOFF §5). */

// The real self-or-staff gate runs; only the session and the DB are faked.
let user: Record<string, unknown> | null = null;
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => (user ? { ok: true, user } : { ok: false, status: 401, error: 'Missing bearer token' }),
  authError: (r: { status: number; error: string }) => Response.json({ error: r.error }, { status: r.status }),
}));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
const member = (athleteId: string) => ({ email: `${athleteId}@x`, isSuperUser: false, canApprove: false, isStaff: false, athleteId, role: 'runner', isCoreRunner: false });
const SELF = member('a1');
const OTHER = member('a2');
const STAFF = { ...member('c1'), role: 'coach', isStaff: true };


let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { GET } = await import('@/app/api/athletes/[id]/quality-pace/route');
const call = (query = '', id = 'a1') =>
  GET(new Request(`http://x/api/athletes/${id}/quality-pace${query}`, { headers: { authorization: 'Bearer t' } }), { params: Promise.resolve({ id }) });

const tempo = {
  dayOfWeek: 2, name: 'טמפו', workoutKey: 'k-tempo', targetZone: 'tempo',
  steps: [
    { order: 0, type: 'warmup', durationType: 'distance', durationValue: 2000, targetType: 'no_target' },
    { order: 1, type: 'active', durationType: 'distance', durationValue: 6000, targetType: 'pace', targetZone: 'tempo', targetPaceMinPerKm: 270, targetPaceMaxPerKm: 270 },
  ],
} as never;
const lap = (m: number, s: number) => ({ distance: m, duration: s });
// 2 km easy at 6:00, then 6 km at `pace`.
const laps = (pace: number) => [lap(1000, 360), lap(1000, 360), ...Array.from({ length: 6 }, () => lap(1000, pace))];
const qrun = (id: string, day: string, pace: number): QualityRun => ({ id, start_time: `${day}T06:00:00+00:00`, laps: laps(pace), workout: tempo });

beforeEach(() => {
  user = null;
  db = createMemoryDb({
    schema: {
      athlete_activities: ['id', 'athlete_id', 'start_time', 'activity_type', 'laps'],
      activity_plan_matches: ['activity_id', 'weekly_plan_id', 'workout_key', 'group_number'],
      weekly_plans: ['id', 'parsed_workouts'],
    },
  });
});

describe('qualityPace', () => {
  it('the warm-up is out: only the 6 km block counts', () => {
    expect(qualityOfRun(qrun('r', '2026-12-01', 270))).toEqual({ m: 6000, s: 1620 });
  });
  it('no laps: no quality', () => {
    expect(qualityOfRun({ ...qrun('r', '2026-12-01', 270), laps: null })).toBeNull();
  });
  it('12 weeks → months; pace = time ÷ distance; change = last − first', () => {
    const r = qualityPace([qrun('a', '2026-10-06', 290), qrun('b', '2026-12-08', 270), qrun('c', '2026-12-10', 280)], { today: '2026-12-16', weeks: 12 });
    expect(r.granularity).toBe('month');
    expect(r.series.map((p) => p.period)).toEqual(['2026-09', '2026-10', '2026-11', '2026-12']);
    expect(r.series.map((p) => p.paceSecPerKm)).toEqual([null, 290, null, 275]);
    expect(r.series[3]).toMatchObject({ km: 12, runs: 2 });
    expect(r.changeSecPerKm).toBe(-15);
    expect(r.averageSecPerKm).toBe(280);
  });
  it('4 weeks → Monday activity weeks; one point gives no change', () => {
    expect(qualityPeriods('2026-12-16', 4)).toEqual(['2026-11-23', '2026-11-30', '2026-12-07', '2026-12-14']);
    const r = qualityPace([qrun('a', '2026-12-15', 270), qrun('old', '2026-11-01', 250)], { today: '2026-12-16', weeks: 4 });
    expect(r.granularity).toBe('week');
    expect(r.series.map((p) => p.paceSecPerKm)).toEqual([null, null, null, 270]);
    expect(r.changeSecPerKm).toBeNull();
  });
  it('weeks param: 4/12/26, else 12', () => {
    expect([4, 12, 26].map((w) => qualityWeeksParam(String(w)))).toEqual([4, 12, 26]);
    expect(qualityWeeksParam('9')).toBe(12);
  });
});

describe('GET /api/athletes/[id]/quality-pace', () => {
  const easy = { dayOfWeek: 3, name: 'קלה', workoutKey: 'k-easy', steps: [{ order: 0, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }] };
  // workoutPlanForGroup names the plan's sessions day-<d>-part-<n>-<kind>, as the matcher stores them.
  const seed = () => {
    const day = addDaysToDateStr(israelToday(), -1);
    db.tables.athlete_activities.push(
      { id: 'q', athlete_id: 'a1', start_time: `${day}T06:00:00`, activity_type: 'running', laps: laps(270) },
      { id: 'e', athlete_id: 'a1', start_time: `${day}T18:00:00`, activity_type: 'running', laps: laps(300) },
    );
    db.tables.activity_plan_matches.push(
      { activity_id: 'q', weekly_plan_id: 'p', workout_key: 'day-2-part-1-single', group_number: 2 },
      { activity_id: 'e', weekly_plan_id: 'p', workout_key: 'day-3-part-1-single', group_number: 2 },
    );
    db.tables.weekly_plans.push({ id: 'p', parsed_workouts: { workouts: [tempo, easy] } });
  };
  it('the fixture workout is a quality type, the easy one is not', () => {
    expect(['intervals', 'tempo', 'fartlek']).toContain(classifyWorkout(tempo));
    expect(classifyWorkout(easy as never)).not.toBe('tempo');
  });
  it('self: 200, only the quality run counts', async () => {
    user = SELF; seed();
    const res = await call('?weeks=4');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.granularity).toBe('week');
    expect(body.averageSecPerKm).toBe(270);
    expect(body.series.reduce((a: number, p: { runs: number }) => a + p.runs, 0)).toBe(1);
  });
  it('staff: 200', async () => {
    user = STAFF; seed();
    expect((await call()).status).toBe(200);
  });
  it('another member: 403, nothing read', async () => {
    user = OTHER; seed();
    expect((await call()).status).toBe(403);
    expect(db.log).toEqual([]);
  });
  it('signed out: 401', async () => {
    expect((await call()).status).toBe(401);
  });
});
