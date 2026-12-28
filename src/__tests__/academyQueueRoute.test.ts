import { beforeEach, describe, expect, it, vi } from 'vitest';

/** GET /api/academy/queue: which runs it hands to the queue as carrying a report. */

let tables: Record<string, unknown[]> = {};
let notRead = '';
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'coach' } }) }));
vi.mock('@/lib/academy/pairing-server', () => ({ visibleTraineeIds: async () => null }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (t: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'in', 'gte', 'lte', 'order', 'range', 'eq']) q[m] = () => q;
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve(t === notRead ? { data: null, error: { code: '57014', message: 'timeout' } } : { data: tables[t] ?? [], error: null }).then(ok);
      return q;
    },
  }),
}));
let on = false, noPlan = false;
vi.mock('@/lib/features/server', async (orig) => ({
  ...(await orig<typeof import('@/lib/features/server')>()),
  isFeatureEnabled: async (key: string) => key === 'coach_runs_without_plan' && on,
}));
const free = [{ id: 'row-8', date: '2026-10-07', distance: 5000 }, { id: 'row-9', date: '2026-10-08', distance: 8000 }];
const run = { id: 'row-7', date: '2026-10-06' };
vi.mock('@/lib/academy/report', () => ({
  sundayOf: (d: string) => d,
  addDaysStr: () => '2026-10-10',
  computeAcademyWeekAdherence: async () => ({
    weekStart: '2026-10-04', weekEnd: '2026-10-10', tolerances: {},
    athletes: [{ athleteId: 't1', name: 'א', ...(noPlan ? { noPlan: true, week: { plannedCount: 0, completedCount: 0, workouts: [], unmatched: free } } : { week: { unmatched: free, plannedCount: 1, completedCount: 1, workouts: [{ date: '2026-10-05', name: 'קל', completed: true, actual: run, planned: {}, pace: { status: 'unknown', actual: null } }] } }) }],
  }),
}));

const { GET } = await import('@/app/api/academy/queue/route');
const load = async () => (await GET(new Request('http://x/api/academy/queue?weekStart=2026-10-04'))).json();

beforeEach(() => {
  notRead = '';
  on = noPlan = false;
  tables = {
    workout_feedback: [{ athlete_id: 't1', garmin_activity_id: 77, pain: true, comment: null, wants_feedback: null }],
    athlete_activities: [{ id: 'row-7', athlete_id: 't1', garmin_activity_id: 77, start_time: '2026-10-06T05:00:00Z' }],
  };
});

describe('the report of a run', () => {
  it('lifts the trainee when the run was a day after its workout', async () => {
    expect((await load()).rows[0].urgency).toBeGreaterThan(1e7);
  });

  it('a report on a run of another week lifts nobody', async () => {
    tables.athlete_activities = [{ id: 'row-7', athlete_id: 't1', garmin_activity_id: 77, start_time: '2026-10-12T05:00:00Z' }];
    expect((await load()).rows[0].urgency).toBeLessThan(1e7);
  });

  it('all read: no mark', async () => {
    expect(await load()).not.toHaveProperty('reportsUnread');
  });

  it.each(['workout_feedback', 'athlete_activities'])('R119-08: %s not read: the queue still answers, and says so', async (table) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    notRead = table;
    const body = await load();
    expect(body.reportsUnread).toBe(true);
    expect(body.rows).toHaveLength(1);
  });
});

describe('runs of a week with no plan (`coach_runs_without_plan`)', () => {
  it('off: nothing is asked for', async () => {
    noPlan = true;
    expect(await load()).toMatchObject({ rows: [{ reason: 'reviewed', pendingCount: 0, workouts: [], noPlan: true }], totals: { pending: 0 } });
  });

  it('on: each waits for a word, the newest is named, and none is a missed one', async () => {
    noPlan = on = true;
    const { rows: [row], totals } = await load();
    expect(row).toMatchObject({ reason: 'unreviewed', pendingCount: 2, missedCount: 0, plannedCount: 0, noPlan: true, headline: { activityId: 'row-9', unplanned: true, distanceM: 8000 } });
    expect(row.workouts.map((w: { activityId: string; unplanned?: true }) => [w.activityId, w.unplanned])).toEqual([['row-8', true], ['row-9', true]]);
    expect(totals.pending).toBe(2);
  });

  it('on: one that was answered leaves', async () => {
    noPlan = on = true;
    tables.academy_workout_feedback = [{ athlete_id: 't1', workout_date: '2026-10-07', activity_id: 'row-8' }, { athlete_id: 't1', workout_date: '2026-10-08', activity_id: null }];
    expect((await load()).rows[0]).toMatchObject({ reason: 'reviewed', pendingCount: 0, reviewedCount: 2 });
  });

  it('a week with a plan is the same on and off: one more run is not the coach\'s to answer', async () => {
    const before = await load();
    on = true;
    expect(await load()).toEqual(before);
  });
});
