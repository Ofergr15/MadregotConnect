import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

/** One trainee's week that could not be read took the coach's whole board down. The real route over a database in memory; made-up people. */
const WEEK = '2026-12-13'; const LAST = '2026-12-06';
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
/** Plans of which nobody can tell whether they were sent. */
let traceDown: string[] = [];
let versionsDown = false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => db.client.from(t), storage: { from: () => ({ list: async () => ({ data: null, error: traceDown.includes('club') ? { message: 'timeout' } : null }) }) } }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'coach', isStaff: true, isSuperUser: true } }) }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), visibleTraineeIds: async () => null }));
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<object>()), isFeatureEnabled: async () => false }));
const { GET } = await import('@/app/api/academy/coach-today/route');
const { computeAcademyWeekAdherence } = await import('@/lib/academy/report');
const { PLAN_NOT_READ } = await import('@/lib/academy/coach-today');

const person = (id: string, group_id: string | null = null) => db.tables.athletes.push({ id, coach_id: COACH_ID, name: id, status: 'active', approved: true, group_id, is_academy: true, is_youth: false, academy_joined_on: '2026-02-01', created_at: '2026-01-01T00:00:00Z', garmin_auth: { t: 1 } });
const plan = (id: string, athlete_id: string | null, status: string, week: string, ...d: number[]) => db.tables.weekly_plans.push({ id, coach_id: COACH_ID, athlete_id, week_start_date: week, status, created_at: '2026-12-01T00:00:00Z',
  parsed_workouts: { workouts: d.map((dayOfWeek) => ({ dayOfWeek, name: 'Easy', distanceMinKm: 10, distanceMaxKm: 10, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 10000, targetType: 'no_target' }] })) } });
type Row = { athleteId: string; today: { name: string; state: string }; strip: Array<{ state: string }>; reasons: Array<{ kind: string; count?: number }>; planNotRead?: true; noPlan?: true };
const board = async () => {
  const res = await GET(new Request('http://x/api/academy/coach-today'));
  const body = await res.json() as { trainees: Row[]; missing?: string[] };
  return { status: res.status, missing: body.missing, of: (id: string) => body.trainees.find((t) => t.athleteId === id)! };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-16T09:00:00Z')); // Wednesday
  vi.spyOn(console, 'error').mockImplementation(() => {});
  traceDown = []; versionsDown = false;
  db = createMemoryDb({ schema: SCHEMA, fail: (q) => ((q.table === 'workout_deliveries' && traceDown.some((id) => q.filters.some((f) => f.includes(id)))) || (versionsDown && q.table === 'weekly_plan_versions') ? { code: '57014', message: 'timeout' } : null) });
  db.tables.groups.push({ id: 'g1', name: 'Group 1', coach_id: COACH_ID });
  person('t'); person('u');
  plan('own-t', 't', 'draft', WEEK, 0, 1, 3); plan('own-u', 'u', 'pushed', WEEK, 0, 1, 3);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('one week that could not be read', () => {
  it('says so for that trainee, and the others are as always', async () => {
    traceDown = ['own-t'];
    const b = await board();
    expect(b.status).toBe(200);
    expect(b.missing).toEqual(['thisWeek']);
    expect(b.of('u')).toMatchObject({ today: { name: 'Easy', state: 'notyet' }, reasons: [{ kind: 'missedStreak', count: 3 }] });
    const t = b.of('t');
    expect(t).toMatchObject({ planNotRead: true, today: { name: PLAN_NOT_READ, state: 'notyet' }, reasons: [] });
    expect(t.noPlan).toBeUndefined();
    expect(t.strip).toHaveLength(7);
    expect(t.strip.some((d) => d.state === 'missed')).toBe(false);
  });
  it('the club\'s week does not stand in for it, and one of the club\'s is unknown only for whoever follows it', async () => {
    person('p', 'g1'); db.tables.athletes.find((a) => a.id === 't')!.group_id = 'g1';
    plan('club', null, 'pushed', WEEK, 3);
    traceDown = ['own-t'];
    let b = await board();
    expect(b.of('t').planNotRead).toBe(true);
    expect(b.of('p').today.name).toBe('Easy');
    db.tables.weekly_plans.find((p) => p.id === 'club')!.status = 'draft';
    db.tables.weekly_plans.find((p) => p.id === 'own-t')!.status = 'pushed';
    traceDown = ['club'];
    b = await board();
    expect(['t', 'u', 'p'].map((id) => !!b.of(id).planNotRead)).toEqual([false, false, true]);
  });
  it('of last week: the others keep theirs, and the board still names the part', async () => {
    plan('last-t', 't', 'draft', LAST, 5); plan('last-u', 'u', 'pushed', LAST, 5);
    traceDown = ['last-t'];
    const b = await board();
    expect(b.missing).toEqual(['lastWeek']);
    expect(b.of('u').reasons).toEqual([{ kind: 'missedStreak', count: 4 }]);
    expect(b.of('t').planNotRead).toBeUndefined();
  });
  it('no draft at all can be read: the board is an error, as before', async () => {
    versionsDown = true;
    expect((await board()).status).toBe(500);
  });
  it('whoever sums or mails the numbers still gets an error and not a zero', async () => {
    traceDown = ['own-t'];
    await expect(computeAcademyWeekAdherence({ weekStart: WEEK })).rejects.toMatchObject({ name: 'PlanNotRead' });
  });
  it('all read: nothing is marked', async () => {
    db.tables.workout_deliveries.push({ plan_id: 'own-t' });
    const b = await board();
    expect(b.of('t')).toMatchObject({ today: { name: 'Easy' }, reasons: [{ kind: 'missedStreak', count: 3 }] });
    expect(b.of('t').planNotRead).toBeUndefined();
    expect(b.missing).toBeUndefined();
  });
});
