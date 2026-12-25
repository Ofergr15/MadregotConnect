// The club's week is sent to the watches from today on (2026-12-25): a day that has passed is not put on a watch,
// and whoever got it before still counts as having the week. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { runnerWeek } from '@/lib/plans/watch-status';
import { NOTHING_TO_SEND } from '@/lib/plans/pack-copies';
import { createMemoryDb } from './helpers/memory-db';

const WEEK = '2026-12-20'; // the clock below is Wednesday, day 3
let db: ReturnType<typeof createMemoryDb>;
const h = vi.hoisted(() => ({ sent: {} as Record<string, number[]> }));
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({ ok: true, user: { isStaff: true, isSuperUser: true, role: 'admin', name: 'coach', athleteId: 'coach' } }),
  authError: () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/watch', () => ({ appleCandidates: async () => new Set(), resolveWatchProvider: () => 'garmin', deliverWeek: vi.fn() }));
vi.mock('@/lib/plans/club-week-cleanup', () => ({ cleanClubWeekStrays: async () => ({ status: 'ok', athletes: [] }) }));
vi.mock('@/lib/garmin/push-week', () => ({
  pushWeekToAthlete: async (a: { athlete: { id: string; name: string }; plannedWorkouts: Array<{ dayOfWeek: number }> }) => {
    h.sent[a.athlete.id] = a.plannedWorkouts.map((w) => w.dayOfWeek);
    return { athleteId: a.athlete.id, athleteName: a.athlete.name, status: 'success' };
  },
}));
const { POST } = await import('@/app/api/garmin/push-workouts/route');

const on = (...days: number[]) => days.map((dayOfWeek) => ({ dayOfWeek, name: `d${dayOfWeek}`, steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 600, targetType: 'no_target' }] }));
const send = async (batches: Array<{ workouts: unknown[]; athleteIds: string[] }>, over: Record<string, unknown> = {}) => {
  const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ planId: 'p', weekStartDate: WEEK, wholeWeek: true, batches, ...over }) }) as never);
  return { code: res.status, body: await res.json() as { code?: string; results?: Array<{ athleteId: string; status: string }> } };
};
const plan = () => db.tables.weekly_plans[0];
const lines = () => Object.keys(JSON.parse(db.tables.app_settings[0].value)[WEEK].runners).sort();
const had = (runners: Record<string, boolean>) => db.tables.app_settings.push({ key: 'week_watch_results', updated_at: '2026-12-20T00:00:00Z',
  value: JSON.stringify({ [WEEK]: { at: '2026-12-20T00:00:00Z', by: 'coach', runners: Object.fromEntries(Object.entries(runners).map(([id, ok]) => [id, { name: id, ok, at: '2026-12-20T00:00:00Z' }])) } }) });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T10:00:00Z') });
  h.sent = {};
  db = createMemoryDb({ unique: { app_settings: [['key']] }, schema: {
    athletes: ['id', 'name', 'email', 'coach_id', 'status', 'approved', 'role', 'extra_roles', 'is_super_user', 'garmin_auth', 'is_academy', 'group_id'],
    groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
    app_settings: ['key', 'value', 'updated_at'],
  } });
  ['SUB 2:30', 'SUB 2:35', 'SUB 2:45'].forEach((marathonGoal, i) => db.tables.groups.push({ id: `g${i + 1}`, coach_id: COACH_ID, name: `g${i + 1}`, pace_profile: { marathonGoal }, created_at: '2026-01-01' }));
  for (const [id, group_id] of [['a', 'g1'], ['b', 'g2'], ['x', null]]) {
    db.tables.athletes.push({ id, name: id, coach_id: COACH_ID, status: 'active', approved: true, role: 'athlete', garmin_auth: { t: 1 }, is_academy: false, group_id });
  }
  db.tables.weekly_plans.push({ id: 'p', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'pushed', parsed_workouts: { workouts: on(0, 3, 5) }, created_at: '2026-12-19T00:00:00Z' });
});
afterEach(() => { vi.useRealTimers(); });

describe("the club's week, sent on Wednesday", () => {
  it('goes from today on, and it is still the whole week', async () => {
    const { code, body } = await send([{ workouts: on(0, 2, 3, 5), athleteIds: ['a', 'b'] }]);
    expect(code).toBe(200);
    expect(h.sent).toEqual({ a: [3, 5], b: [3, 5] });
    expect(body.results!.map((r) => r.status)).toEqual(['success', 'success']);
    expect(plan().status).toBe('pushed');
  });

  it("today is Israel's day", async () => {
    vi.setSystemTime(new Date('2026-12-23T22:30:00Z')); // Thursday 00:30 in Israel
    await send([{ workouts: on(3, 4), athleteIds: ['a'] }]);
    expect(h.sent.a).toEqual([4]);
  });

  it.each([['', ['a']], [' (also with somebody who is in no pack)', ['a', 'x']]])('all of it in the past: "nothing to send", and nothing changes%s', async (_n, athleteIds) => {
    had({ a: true });
    const before = JSON.stringify(db.tables);
    const { code, body } = await send([{ workouts: on(0, 2), athleteIds }]);
    expect([code, body.code]).toEqual([409, NOTHING_TO_SEND.code]);
    expect(h.sent).toEqual({});
    expect(JSON.stringify(db.tables)).toBe(before);
  });

  it('a runner whose days have all passed is no failure, and keeps the line of the send that reached them', async () => {
    had({ a: true, b: true });
    const { body } = await send([{ workouts: on(0), athleteIds: ['a'] }, { workouts: on(0, 5), athleteIds: ['b'] }]);
    expect(h.sent).toEqual({ b: [5] });
    expect(body.results).toEqual([expect.objectContaining({ athleteId: 'b', status: 'success' })]);
    expect(lines()).toEqual(['a', 'b']);
    expect(plan().status).toBe('pushed');
  });

  it('one who never got them is not counted as having the week', async () => {
    had({ a: false });
    await send([{ workouts: on(0), athleteIds: ['a'] }, { workouts: on(0, 5), athleteIds: ['b'] }]);
    expect(lines()).toEqual(['b']);
  });

  it('one chosen day goes as chosen, also when it has passed', async () => {
    await send([{ workouts: on(1), athleteIds: ['a'] }, { workouts: on(1), athleteIds: ['b'] }], { wholeWeek: false });
    expect(h.sent).toEqual({ a: [1], b: [1] });
  });

  it('some chosen days: only those ahead', async () => {
    await send([{ workouts: on(1, 4), athleteIds: ['a'] }], { wholeWeek: false });
    expect(h.sent.a).toEqual([4]);
  });

  it("the saved week sent again from the history: each pack's days from today on", async () => {
    await send([], { batches: undefined, wholeWeek: undefined, byAthleteGroup: true, workouts: on(0), athleteIds: ['a'] });
    expect(h.sent.a).toEqual([3, 5]);
  });
});

it("a trainee's own week goes whole, as before", async () => {
  plan().athlete_id = 'a';
  await send([{ workouts: on(0, 5), athleteIds: ['a'] }]);
  expect(h.sent.a).toEqual([0, 5]);
});

it('the count per runner is of what is on the watch: a passed day that was delivered still counts', () => {
  const row = (workout_date: string, created_at: string) => ({ athlete_id: 'a', workout_date, status: 'success', garmin_workout_id: '1', error_message: null, created_at });
  expect(runnerWeek([row('2026-12-20', '2026-12-19T00:00:00Z'), row('2026-12-25', '2026-12-23T10:00:00Z')], WEEK, [0, 5]))
    .toMatchObject({ ok: 2, total: 2, state: 'ok' });
});
