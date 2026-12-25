// A send to the watches never opens the club's draft: a day sent to one runner used to make the whole week visible to everybody.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { publishedForRunner } from '@/lib/plans/published-week';
import { createMemoryDb } from './helpers/memory-db';

const WEEK = '2026-12-20';
let db: ReturnType<typeof createMemoryDb>;
let unread = false;
const h = vi.hoisted(() => ({ sent: [] as string[] }));
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({ ok: true, user: { isStaff: true, name: 'coach', athleteId: 'coach' } }),
  authError: () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), academyTraineesNotYours: async () => [] }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/plans/cache', async (orig) => ({ ...(await orig<object>()), revalidateWeeklyPlans: () => {} }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/watch', () => ({ appleCandidates: async () => new Set(), resolveWatchProvider: () => 'garmin', deliverWeek: vi.fn() }));
vi.mock('@/lib/garmin/push-week', () => ({
  // As the real one: a delivery is written, and it is a trace of a send (lib/plans/given-plan).
  pushWeekToAthlete: async (a: { athlete: { id: string; name: string }; planId: string }) => {
    h.sent.push(a.athlete.id);
    db.tables.workout_deliveries.push({ athlete_id: a.athlete.id, plan_id: a.planId, status: 'success' });
    return { athleteId: a.athlete.id, athleteName: a.athlete.name, status: 'success' };
  },
}));

const { POST } = await import('@/app/api/garmin/push-workouts/route');

const workouts = [1, 4].map((dayOfWeek) => ({ dayOfWeek, name: `d${dayOfWeek}`, steps: [] }));
const send = async (over: Record<string, unknown>) => {
  const res = await POST(new Request('http://x/api/garmin/push-workouts', {
    method: 'POST', body: JSON.stringify({ planId: 'p', weekStartDate: WEEK, ...over }),
  }) as never);
  return { status: res.status, body: await res.json() };
};
const batches = (days: number[], athleteIds: string[]) => [{ workouts: workouts.filter((w) => days.includes(w.dayOfWeek)), athleteIds }];
/** What each runner's own reader keeps of the week's rows. */
const seenBy = async (id: string) => (await publishedForRunner(db.client as never, structuredClone(db.tables.weekly_plans) as never[], id)).length;
const status = () => db.tables.weekly_plans[0].status;
const version = (state: string, over = {}) => db.tables.weekly_plan_versions.push({
  id: `v-${state}`, plan_id: 'p', state, week_start: WEEK, athlete_id: null, version: 1, published_at: '2026-12-19T00:00:00Z', source: {}, ...over,
});

beforeEach(() => {
  h.sent = []; unread = false;
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T10:00:00Z') });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({
    unique: { app_settings: [['key']] },
    schema: {
      athletes: ['id', 'name', 'email', 'coach_id', 'status', 'approved', 'role', 'extra_roles', 'is_super_user', 'garmin_auth', 'is_academy', 'group_id'],
      groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
      weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'published_by', 'publish_at', 'publish_opts', 'created_by', 'created_at', 'updated_at', 'source', 'version', 'body'],
      workout_deliveries: ['athlete_id', 'plan_id', 'status'],
      activity_plan_matches: ['weekly_plan_id', 'workout_key'],
      app_settings: ['key', 'value', 'updated_at'],
    },
    fail: (q) => (unread && q.table === 'weekly_plan_versions' ? { message: 'timeout' } : null),
  });
  Object.assign(db.client, { storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) } });
  db.tables.groups.push({ id: 'g1', coach_id: COACH_ID, name: 'g1', pace_profile: { marathonGoal: 'SUB 2:30' }, created_at: '2026-01-01' });
  for (const id of ['a', 'b']) {
    db.tables.athletes.push({ id, name: id, coach_id: COACH_ID, status: 'active', approved: true, role: 'athlete', garmin_auth: { t: 1 }, is_academy: false, group_id: 'g1' });
  }
  db.tables.weekly_plans.push({ id: 'p', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'draft', parsed_workouts: { workouts }, created_at: '2026-12-19T00:00:00Z' });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the club week is a draft', () => {
  it.each([
    ['one day to one runner', { wholeWeek: false, notifyLines: {}, batches: batches([1], ['a']) }],
    ['one day to everybody', { wholeWeek: false, notifyLines: {}, batches: batches([1], ['a', 'b']) }],
    ['the whole week to one runner, from the planner', { wholeWeek: true, notifyLines: {}, batches: batches([1, 4], ['a']) }],
    ['one day, from a sender that names no lines', { wholeWeek: false, batches: batches([1], ['a']) }],
    ['again from the history', { byAthleteGroup: true, workouts, athleteIds: ['a'] }],
  ])('%s: refused in words, nothing is sent or recorded, and nobody sees the week', async (_case, over) => {
    const { status: code, body } = await send(over);
    expect(code).toBe(409);
    expect(body).toMatchObject({ code: 'draft_not_sent', error: expect.stringContaining('השבוע עוד טיוטה') });
    expect(h.sent).toEqual([]);
    expect(db.tables.app_settings).toEqual([]);
    expect(status()).toBe('draft');
    expect([await seenBy('a'), await seenBy('b')]).toEqual([0, 0]);
  });

  it('a week that was taken back is not put up again by a day of it', async () => {
    version('unpublished');
    expect((await send({ wholeWeek: false, batches: batches([1], ['a']) })).body.code).toBe('draft_not_sent');
    expect(await seenBy('b')).toBe(0);
  });

  it('whether it was given could not be read: nothing is sent, and it is said', async () => {
    unread = true;
    expect(await send({ wholeWeek: false, batches: batches([1], ['a']) })).toMatchObject({ status: 503, body: { code: 'unavailable' } });
    expect(h.sent).toEqual([]);
  });

  it('the week setup sends the whole week to everybody, and that is what publishes it', async () => {
    expect((await send({ wholeWeek: true, notifyAthletes: true, batches: batches([1, 4], ['a', 'b']) })).status).toBe(200);
    expect(status()).toBe('pushed');
    expect([await seenBy('a'), await seenBy('b')]).toEqual([1, 1]);
  });
});

describe('a week the runners have', () => {
  it('published: a day goes to one runner, as before', async () => {
    db.tables.weekly_plans[0].status = 'pushed';
    expect((await send({ wholeWeek: false, notifyLines: {}, batches: batches([1], ['a']) })).status).toBe(200);
    expect(h.sent).toEqual(['a']);
  });

  it('sent, and saved as a draft since: they see it already, so a day of it goes', async () => {
    version('published');
    expect(await seenBy('b')).toBe(1);
    expect((await send({ wholeWeek: false, notifyLines: {}, batches: batches([1], ['a']) })).status).toBe(200);
    expect(h.sent).toEqual(['a']);
  });

  it("a trainee's own draft: the coach's send is what gives it to them", async () => {
    db.tables.weekly_plans[0].athlete_id = 'a';
    expect((await send({ wholeWeek: false, batches: batches([1], ['a']) })).status).toBe(200);
    expect(h.sent).toEqual(['a']);
  });
});
