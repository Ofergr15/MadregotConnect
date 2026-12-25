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
const run = { id: 'row-7', date: '2026-10-06' };
vi.mock('@/lib/academy/report', () => ({
  sundayOf: (d: string) => d,
  addDaysStr: () => '2026-10-10',
  computeAcademyWeekAdherence: async () => ({
    weekStart: '2026-10-04', weekEnd: '2026-10-10', tolerances: {},
    athletes: [{ athleteId: 't1', name: 'א', week: { plannedCount: 1, completedCount: 1, workouts: [{ date: '2026-10-05', name: 'קל', completed: true, actual: run, planned: {}, pace: { status: 'unknown', actual: null } }] } }],
  }),
}));

const { GET } = await import('@/app/api/academy/queue/route');
const load = async () => (await GET(new Request('http://x/api/academy/queue?weekStart=2026-10-04'))).json();

beforeEach(() => {
  notRead = '';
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
