import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from '@/__tests__/helpers/memory-db';

/**
 * Nobody the club has not approved is sent a workout. The real reconnect, the real own-week and the
 * real push run here over an in-memory database; only Garmin itself is a fake account.
 */
const h = vi.hoisted(() => ({ db: null as unknown, created: [] as string[], deleted: [] as string[] }));

vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class {
    async createWorkout() { const id = `g${h.created.length + 1}`; h.created.push(id); return id; }
    async scheduleWorkout() {}
    async deleteWorkout(id: string) { h.deleted.push(id); }
    async verifyWorkoutOnAccount() {}
  },
}));
vi.mock('@/lib/garmin/converter', () => ({ convertToGarminWorkout: () => ({}) }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: async () => {} }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db }));
vi.mock('@/lib/plans/scope-server', () => ({ youthPlanReader: async () => false, youthReaders: async () => new Set(), isManualPlan: () => false, YouthNotRead: class extends Error {} }));
vi.mock('@/lib/day-session/server', () => ({ readDaySession: async () => ({ session: null }) }));

import { COACH_ID, SUPER_USER_EMAIL } from '@/lib/constants';
import { getDisplayWeekStart } from '@/lib/plans/workout-parsing';
import { pushWeekToAthlete } from '@/lib/garmin/push-week';
import { startDaySessionSend } from '@/lib/day-session/watch';
import { deliverWeek } from '@/lib/watch';
import { sendWaitingAfterReconnect } from '@/lib/watch/reconnect';
import { resetWatchSchemaCache } from '@/lib/watch/schema';
import { approvedForWatch } from '@/lib/watch/approved';

// A send skips the days that have passed (lib/garmin/push-week.ts): these stand in the week they send.
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-04T06:00:00Z') });

const ATHLETE_COLS = ['id', 'name', 'garmin_auth', 'is_academy', 'group_id', 'approved', 'status', 'role', 'email', 'extra_roles', 'is_super_user', 'max_hr_bpm'];
const DELIVERY_COLS = ['id', 'plan_id', 'athlete_id', 'workout_date', 'workout_data', 'garmin_workout_id', 'status', 'error_message', 'created_at', 'workout_key', 'provider', 'provider_plan_id', 'superseded_at', 'removed_at', 'device_confirmed_at'];

function setup(athlete: Record<string, unknown>, athleteCols = ATHLETE_COLS) {
  const d = createMemoryDb({
    schema: {
      athletes: athleteCols,
      groups: ['id', 'coach_id', 'pace_profile'],
      weekly_plans: ['id', 'coach_id', 'week_start_date', 'athlete_id', 'parsed_workouts', 'status', 'created_at'],
      workout_deliveries: DELIVERY_COLS,
      athlete_devices: ['id', 'athlete_id', 'revoked_at', 'scheduler_authorized'],
    },
    defaults: { workout_deliveries: () => ({ provider: 'garmin', created_at: new Date().toISOString() }) },
  });
  d.tables.athletes.push({ id: 'a1', name: 'New', garmin_auth: { t: 1 }, is_academy: false, group_id: null, role: 'runner', email: 'n@example.com', ...athlete });
  const week = getDisplayWeekStart(new Date());
  // Every day of the week, so "from today on" is never empty whatever day this runs.
  const workouts = [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({ dayOfWeek, name: `d${dayOfWeek}`, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 1000, targetType: 'no_target' }] }));
  d.tables.weekly_plans.push({ id: 'p1', coach_id: COACH_ID, week_start_date: week, athlete_id: null, status: 'pushed', parsed_workouts: { workouts } });
  // The club week went out: somebody else holds a confirmed delivery of it.
  d.tables.workout_deliveries.push({ id: 'other', plan_id: 'p1', athlete_id: 'member', workout_date: week, status: 'success', provider: 'garmin' });
  h.db = d.client;
  return d;
}

/** The same database, except that the approval read (and only it) fails. */
function breakApproval(client: any, how: 'error' | 'throw') {
  return { ...client, from: (t: string) => {
    const q = client.from(t);
    if (t !== 'athletes') return q;
    const select = q.select.bind(q);
    q.select = (cols: string, o?: unknown) => {
      if (!cols.includes('approved')) return select(cols, o);
      if (how === 'throw') throw new Error('network');
      return { in: async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) };
    };
    return q;
  } };
}

beforeEach(() => {
  h.created = []; h.deleted = [];
  resetWatchSchemaCache();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('a fresh Garmin connect re-sends the waiting week', () => {
  it.each([
    ['an approved member', { approved: true, status: 'active' }],
    ['a member approved but still invited', { approved: true, status: 'invited' }],
    ['staff whose row was never approved', { approved: false, status: 'active', role: 'coach' }],
    ['a row from before approvals (null)', { approved: null, status: 'active' }],
  ])('to %s', async (_who, row) => {
    setup(row);
    expect(await sendWaitingAfterReconnect('a1')).toBeGreaterThan(0);
    expect(h.created.length).toBeGreaterThan(0);
  });

  it.each([
    ['invited', { approved: false, status: 'invited' }],
    ['active', { approved: false, status: 'active' }],
  ])('and sends nothing to a pending or declined runner (status %s)', async (_s, row) => {
    const d = setup(row);
    expect(await sendWaitingAfterReconnect('a1')).toBe(0);
    expect(h.created).toEqual([]);
    expect(d.tables.workout_deliveries.filter((r) => r.athlete_id === 'a1')).toEqual([]);
  });

  it.each(['error', 'throw'] as const)('and sends nothing when approval cannot be read (%s)', async (how) => {
    const d = setup({ approved: true, status: 'active' });
    h.db = breakApproval(d.client, how);
    expect(await sendWaitingAfterReconnect('a1')).toBeNull(); // not read is not "nothing was waiting" (0)
    expect(h.created).toEqual([]);
  });
});

const workout = { dayOfWeek: 1, name: 'w', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 1000, targetType: 'no_target' }], workoutKey: 'k' } as never;
const push = (d: ReturnType<typeof setup>) => ({
  supabase: d.client as never, athlete: { id: 'a1', name: 'New', garmin_auth: { t: 1 } }, plannedWorkouts: [workout],
  weekStartDate: '2026-10-04', planId: 'p1', paceTarget: false, notify: false, cleanDayOnce: true,
});

describe('every sender ends at a door that asks', () => {
  it('Garmin: refused before anything is deleted, created or recorded', async () => {
    const d = setup({ approved: false, status: 'active' });
    d.tables.workout_deliveries.push({ id: 'old', plan_id: 'p1', athlete_id: 'a1', workout_date: '2026-10-05', garmin_workout_id: 'gOld', status: 'success' });
    const before = structuredClone(d.tables.workout_deliveries);
    expect(await pushWeekToAthlete(push(d))).toMatchObject({ status: 'failed', error: expect.stringMatching(/not approved/) });
    expect([h.created, h.deleted]).toEqual([[], []]);
    expect(d.tables.workout_deliveries).toEqual(before);
  });

  it('Garmin: goes through for an approved member', async () => {
    const d = setup({ approved: true, status: 'active' });
    expect(await pushWeekToAthlete(push(d))).toMatchObject({ status: 'success' });
    expect(h.created).toHaveLength(1);
  });

  it('Apple: nothing is queued for the phone', async () => {
    const d = setup({ approved: false, status: 'active', garmin_auth: null });
    expect(await deliverWeek('apple', { ...push(d), athlete: { id: 'a1', name: 'New', garmin_auth: null } })).toMatchObject({ status: 'failed' });
    expect(d.tables.workout_deliveries.filter((r) => r.athlete_id === 'a1')).toEqual([]);
  });

  const session = { date: '2026-10-05', title: 't', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 1000, targetType: 'no_target' }] } as never;
  it('day session: a pending runner is skipped, not queued', async () => {
    const d = setup({ approved: false, status: 'active' });
    const s = await startDaySessionSend(session, ['a1'], null);
    await s.work;
    expect([s.queued, s.skipped, h.created.length]).toEqual([0, 1, 0]);
    expect(d.tables.workout_deliveries.filter((r) => r.athlete_id === 'a1')).toEqual([]);
  });

  it('day session: an approval that cannot be read does not take the earlier copy off a member\'s watch', async () => {
    const d = setup({ approved: true, status: 'active' });
    d.tables.workout_deliveries.push({ id: 'old', plan_id: null, athlete_id: 'a1', workout_date: '2026-10-05', workout_key: 'day:2026-10-05', garmin_workout_id: 'gOld', status: 'success', provider: 'garmin' });
    h.db = breakApproval(d.client, 'error');
    // "Skipped" would tell the coach this member has no watch.
    await expect(startDaySessionSend(session, ['a1'], null)).rejects.toThrow('runners-not-read');
    expect([h.created.length, h.deleted.length]).toEqual([0, 0]);
    expect(d.tables.workout_deliveries.some((r) => r.id === 'old')).toBe(true);
  });
});

describe('removed by staff: nothing goes to their watch', () => {
  it.each([
    ['never approved', { approved: false }], ['was approved', { approved: true }],
    ['was a coach', { approved: true, role: 'coach' }], ['was a super user', { approved: true, is_super_user: true }],
  ])('%s', async (_who, row) => {
    const d = setup({ status: 'removed', ...row });
    expect((await approvedForWatch(d.client as never, ['a1'])).size).toBe(0);
    expect(await pushWeekToAthlete(push(d))).toMatchObject({ status: 'failed' });
    expect(await deliverWeek('apple', { ...push(d), athlete: { id: 'a1', name: 'New', garmin_auth: null } })).toMatchObject({ status: 'failed' });
    expect(h.created).toEqual([]);
    expect(d.tables.workout_deliveries.filter((r) => r.athlete_id === 'a1')).toEqual([]);
  });

  it("the owner's own row is the one exception (lib/auth/closed-row)", async () => {
    const d = setup({ status: 'removed', approved: true, email: SUPER_USER_EMAIL });
    expect([...await approvedForWatch(d.client as never, ['a1'])]).toEqual(['a1']);
  });
});

describe('approvedForWatch', () => {
  it('drops an optional column a database does not have, and still answers', async () => {
    const d = setup({ approved: true, status: 'active' }, ATHLETE_COLS.filter((c) => c !== 'extra_roles' && c !== 'is_super_user'));
    expect([...await approvedForWatch(d.client as never, ['a1', 'nobody'])]).toEqual(['a1']);
  });
  it('without the approval column it cannot tell, so nobody', async () => {
    const d = setup({ status: 'active' }, ATHLETE_COLS.filter((c) => c !== 'approved'));
    expect((await approvedForWatch(d.client as never, ['a1'])).size).toBe(0);
  });
});
