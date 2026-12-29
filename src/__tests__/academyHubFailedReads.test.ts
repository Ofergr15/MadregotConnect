import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { failingReads, filtersBy, type ReadCall } from './helpers/failing-reads';

/** GET /api/academy/hub: a failed read is an error or a named part, never "nobody is waiting" or 0. */

const NOW = new Date('2026-12-16T08:00:00Z');
const T1 = uid();
const COACH = uid();
const SCHEMA: Record<string, string[]> = {
  athletes: ['id', 'name', 'status', 'approved', 'coach_id', 'availability', 'academy_pause_reason', 'academy_capacity', 'role', 'extra_roles', 'academy_coach_id', 'garmin_auth', 'created_at', 'is_academy'],
  academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
  weekly_plans: ['id', 'athlete_id', 'week_start_date', 'created_at', 'parsed_workouts'],
  academy_trainee_reports: ['athlete_id', 'workout_date', 'pain', 'created_at', 'read_at'],
  academy_workout_feedback: ['athlete_id', 'author_id', 'created_at', 'sent_at'],
  academy_candidates: ['id', 'accepted_at', 'archived_at'],
  benchmark_results: ['athlete_id', 'time_seconds', 'test_name', 'recorded_on', 'status'],
  academy_payments: ['athlete_id', 'period'],
  events: ['id', 'date'],
  event_registrations: ['athlete_id', 'status', 'event_id'],
  workout_deliveries: ['athlete_id', 'status', 'workout_date'],
};
let db: ReturnType<typeof createMemoryDb>;
let fails: (table: string, calls: ReadCall[]) => boolean = () => false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => failingReads(db.client, (t, c) => fails(t, c)) }));
vi.mock('@/lib/athletes/weekly-volume', () => ({ fetchWeeklyVolume: async () => ({ byAthlete: new Map() }) }));

const { readHub } = await import('@/lib/academy/hub-server');
const hub = (view: 'manager' | 'coach' | 'trainee') => readHub({ view, views: [view], callerId: view === 'trainee' ? T1 : COACH, scope: null, now: NOW });

function seed(schema = SCHEMA) {
  db = createMemoryDb({ schema, maxRows: 1000 });   // one answer holds 1,000 rows, as in production
  db.tables.athletes.push(
    { id: T1, name: 'Shahar', role: 'runner', is_academy: true, academy_coach_id: COACH, garmin_auth: 'x', created_at: '2026-01-01T00:00:00Z' },
    { id: COACH, name: 'Rina', role: 'academy_coach', is_academy: false, academy_capacity: 8, created_at: '2026-01-01T00:00:00Z' },
  );
  db.tables.academy_trainee_reports.push({ athlete_id: T1, workout_date: '2026-12-14', pain: true, created_at: '2026-12-14T08:00:00Z', read_at: null });
  db.tables.academy_candidates.push({ id: 'c1', accepted_at: null, archived_at: null });
  db.tables.benchmark_results.push({ athlete_id: T1, time_seconds: 460, test_name: '2000', recorded_on: '2026-12-01' });
  db.tables.academy_payments?.push({ athlete_id: T1, period: '2026-12-01' });
  db.tables.workout_deliveries.push({ athlete_id: T1, status: 'sent', workout_date: '2026-12-15' });
}

beforeEach(() => {
  fails = () => false;
  seed();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('hub: failed reads', () => {
  it('everything read: the counts, and no `missing`', async () => {
    const h = await hub('manager');
    expect(h.missing).toBeUndefined();
    expect(h.trainees[0]).toMatchObject({ painOpen: true, coachIds: [COACH] });
    expect(h.pipeline).toMatchObject({ registered: 1, assignedNoPlan: 1 });
    expect(h.coaches).toHaveLength(1);
    expect(h.retention).toEqual({ active: 1, paidThisMonth: 1, attendedEventThisMonth: 0 });
    expect(h.roundBuckets).toHaveLength(1);
  });

  it.each(['weekly_plans', 'academy_trainee_reports', 'academy_workout_feedback'])('%s: what the promises are counted from is an error, not zeros', async (table) => {
    fails = (t) => t === table;
    await expect(hub('coach')).rejects.toMatchObject({ code: '57014' });
  });

  it('the roster: an error, not an academy with nobody in it', async () => {
    fails = (t, c) => t === 'athletes' && filtersBy(c, 'eq', 'is_academy');
    await expect(hub('manager')).rejects.toMatchObject({ code: '57014' });
  });

  it.each([
    ['academy_candidates', 'registered'], ['benchmark_results', 'tests'], ['academy_payments', 'retention'], ['events', 'retention'],
  ])('manager, %s: the rest stands and `%s` is named', async (table, part) => {
    fails = (t) => t === table;
    const h = await hub('manager');
    expect(h.missing).toEqual([part]);
    expect(h.counts.noNextPlan).toBe(1);
    if (part === 'registered') expect(h.pipeline).toMatchObject({ registered: null, assignedNoPlan: 1 });
    if (part === 'tests') expect(h.roundBuckets).toBeUndefined();
    if (part === 'retention') expect(h.retention).toBeUndefined();
  });

  it('manager, the coaches: named, the trainees stand', async () => {
    fails = (t, c) => t === 'athletes' && filtersBy(c, 'in', 'role');
    const h = await hub('manager');
    expect(h.missing).toEqual(['coaches']);
    expect(h.trainees).toHaveLength(1);
  });

  it('a rejected result counts neither in the buckets nor in the trainee\'s own tests', async () => {
    const before = (await hub('manager')).roundBuckets;
    db.tables.benchmark_results.push({ athlete_id: T1, time_seconds: 300, test_name: '2000', recorded_on: '2026-12-02', status: 'rejected' });
    expect((await hub('manager')).roundBuckets).toEqual(before);
    expect((await hub('trainee')).me?.benchmarks).toEqual([{ date: '2026-12-01', seconds: 460 }]);
  });

  it('trainee: an unread delivery is not "still on its way", unread tests are named', async () => {
    expect((await hub('trainee')).me).toMatchObject({ watch: 'pushed', benchmarks: [{ seconds: 460 }] });
    fails = (t) => t === 'workout_deliveries' || t === 'benchmark_results';
    const h = await hub('trainee');
    expect(h.me?.watch).toBeNull();
    expect(h.missing).toEqual(['watch', 'benchmarks']);
  });

  it('a list longer than one answer is read to its end: the plan, the pain and the reply after row 1,000 count', async () => {
    const { nextWeekStart } = await hub('coach');
    const id = (i: number) => `a${String(i).padStart(4, '0')}`;
    const many = <T,>(row: (i: number) => T) => Array.from({ length: 1000 }, (_, i) => row(i));
    db.tables.academy_trainee_reports.length = 0;
    db.tables.weekly_plans.push(...many((i) => ({ id: id(i), athlete_id: T1, week_start_date: '2026-11-15', created_at: '2026-11-14T08:00:00Z' })),
      { id: 'zz', athlete_id: T1, week_start_date: nextWeekStart, created_at: '2026-12-15T08:00:00Z' });
    db.tables.academy_workout_feedback.push(...many((i) => ({ id: id(i), athlete_id: T1, author_id: COACH, created_at: '2026-11-20T08:00:00Z', sent_at: '2026-11-20T08:00:00Z' })),
      { id: 'zz', athlete_id: T1, author_id: COACH, created_at: '2026-12-15T08:00:00Z', sent_at: '2026-12-15T08:00:00Z' });
    db.tables.academy_trainee_reports.push(...many((i) => ({ id: id(i), athlete_id: T1, workout_date: '2026-11-19', pain: false, created_at: '2026-11-19T08:00:00Z', read_at: null })),
      { id: 'zz', athlete_id: T1, workout_date: '2026-12-15', pain: true, created_at: '2026-12-15T20:00:00Z', read_at: null });
    expect((await hub('coach')).trainees[0]).toMatchObject({ hasNextPlan: true, painOpen: true, daysSinceContact: 1 });
  });

  it('a table that is not there yet still reads as empty', async () => {
    const { academy_payments: _p, ...rest } = SCHEMA;
    seed(rest);
    const h = await hub('manager');
    expect(h.missing).toBeUndefined();
    expect(h.retention?.paidThisMonth).toBe(0);
  });
});
