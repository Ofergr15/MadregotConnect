import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

/**
 * `week=plan` (owner, 23.12.2026): the four weekly points count Sunday to Saturday and the answer says so.
 * Sunday 20.12.2026: a tempo at 4:40 on Saturday 23:30 and one at 4:20 on Sunday 00:30 are one Monday week
 * and two Sunday weeks.
 */
describe('quality-pace: which week the four points count', () => {
  const at = (iso: string) => vi.setSystemTime(new Date(iso));
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    at('2026-12-20T10:00:00Z');
    user = SELF;
    db.tables.athlete_activities.push(
      { id: 'w0', athlete_id: 'a1', start_time: '2026-12-08T06:00:00+00:00', activity_type: 'running', laps: laps(290) },
      { id: 'sat', athlete_id: 'a1', start_time: '2026-12-19T23:30:00+00:00', activity_type: 'running', laps: laps(280) },
      { id: 'sun', athlete_id: 'a1', start_time: '2026-12-20T00:30:00+00:00', activity_type: 'running', laps: laps(260) },
    );
    for (const activity_id of ['w0', 'sat', 'sun']) {
      db.tables.activity_plan_matches.push({ activity_id, weekly_plan_id: 'p', workout_key: 'day-2-part-1-single', group_number: 2 });
    }
    db.tables.weekly_plans.push({ id: 'p', parsed_workouts: { workouts: [tempo] } });
  });
  afterEach(() => { vi.useRealTimers(); });

  // Written by the code before the change (37cbefb5c, in production): the text itself, key order included.
  const LIVE_4 = '{"athleteId":"a1","weeks":4,"granularity":"week","series":[{"period":"2026-11-23","paceSecPerKm":null,"km":0,"runs":0},{"period":"2026-11-30","paceSecPerKm":null,"km":0,"runs":0},{"period":"2026-12-07","paceSecPerKm":290,"km":6,"runs":1},{"period":"2026-12-14","paceSecPerKm":270,"km":12,"runs":2}],"averageSecPerKm":277,"changeSecPerKm":-20}';
  const LIVE_12 = '{"athleteId":"a1","weeks":12,"granularity":"month","series":[{"period":"2026-09","paceSecPerKm":null,"km":0,"runs":0},{"period":"2026-10","paceSecPerKm":null,"km":0,"runs":0},{"period":"2026-11","paceSecPerKm":null,"km":0,"runs":0},{"period":"2026-12","paceSecPerKm":277,"km":18,"runs":3}],"averageSecPerKm":277,"changeSecPerKm":null}';
  it('without week=plan the answer is the live one, to the letter', async () => {
    expect(await (await call('?weeks=4')).text()).toBe(LIVE_4);
    expect(await (await call('?weeks=12')).text()).toBe(LIVE_12);
    expect(await (await call('?weeks=4&week=monday')).text()).toBe(LIVE_4);
  });

  it('week=plan: Sunday weeks, one run in each, and the echo', async () => {
    const body = await (await call('?weeks=4&week=plan')).json();
    expect(body.weekStartsOn).toBe('sunday');
    expect(body.series).toEqual([
      { period: '2026-11-29', paceSecPerKm: null, km: 0, runs: 0 },
      { period: '2026-12-06', paceSecPerKm: 290, km: 6, runs: 1 },
      { period: '2026-12-13', paceSecPerKm: 280, km: 6, runs: 1 },
      { period: '2026-12-20', paceSecPerKm: 260, km: 6, runs: 1 },
    ]);
    expect(body.changeSecPerKm).toBe(-30);
  });

  it('week=plan on months changes only the echo', async () => {
    const { weekStartsOn, ...rest } = await (await call('?weeks=12&week=plan')).json();
    expect(weekStartsOn).toBe('sunday');
    expect(rest).toEqual(JSON.parse(LIVE_12));
  });

  it("the new week begins on Israel's Sunday, while the server's date is still Saturday", async () => {
    at('2026-12-19T22:45:00Z');
    const last = async (q: string) => (await (await call(q)).json()).series.at(-1);
    expect(await last('?weeks=4&week=plan')).toEqual({ period: '2026-12-20', paceSecPerKm: 260, km: 6, runs: 1 });
    expect(await last('?weeks=4')).toEqual({ period: '2026-12-14', paceSecPerKm: 270, km: 12, runs: 2 });
  });

  it.each([
    ['back, 25.10.2026', '2026-10-24', '2026-10-25', '2026-10-24T20:59:00Z', '2026-10-24T21:01:00Z', '2026-10-18'],
    ['forward, 26.3.2027', '2027-03-27', '2027-03-28', '2027-03-27T20:59:00Z', '2027-03-27T21:01:00Z', '2027-03-21'],
  ])('the clock goes %s: the week changes at midnight in Israel', async (_name, saturday, sunday, before, after, lastSunday) => {
    const [, sat, sun] = db.tables.athlete_activities as Array<{ start_time: string }>;
    sat.start_time = `${saturday}T23:30:00+00:00`;
    sun.start_time = `${sunday}T00:00:30+00:00`;
    const points = async (iso: string) => { at(iso); return (await (await call('?weeks=4&week=plan')).json()).series.slice(-2); };
    expect((await points(before)).at(-1)).toEqual({ period: lastSunday, paceSecPerKm: 280, km: 6, runs: 1 });
    expect(await points(after)).toEqual([
      { period: lastSunday, paceSecPerKm: 280, km: 6, runs: 1 },
      { period: sunday, paceSecPerKm: 260, km: 6, runs: 1 },
    ]);
  });
});
