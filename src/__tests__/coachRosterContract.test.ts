import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectIosContract } from './helpers/ios-contract';

/**
 * iOS contract (round 16, native ניהול home + ניהול › דבוקות ורצים): GET /api/coach/roster.
 * The real handler and the real `computeRoster` run against a fake Supabase client that
 * answers per table. Faked: the staff gate (requireStaff), the DB and the 2-minute cache
 * (unstable_cache → pass-through). What native reads off it: meta.today, club.*, squads,
 * and per runner squad / pack / groupId / availability / lastRun / weekExec / strip / pain.
 */

let tables: Record<string, unknown[]> = {};
function builder(table: string) {
  const b: any = {};
  for (const m of ['select', 'eq', 'neq', 'in', 'is', 'or', 'not', 'lt', 'gt', 'gte', 'lte', 'order', 'limit', 'range', 'returns', 'filter', 'match']) b[m] = () => b;
  const result = () => ({ data: tables[table] ?? [], error: null });
  b.maybeSingle = async () => ({ data: (tables[table] ?? [])[0] ?? null, error: null });
  b.single = b.maybeSingle;
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej);
  return b;
}
const db = { from: (t: string) => builder(t), rpc: async () => ({ data: null, error: null }) };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));
let denied: Response | null = null;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  requireStaffCaller: async () => ({ denied, caller: { athleteId: 'staff', isSuperUser: false, isStaff: true, role: 'admin', roles: ['admin'] } }),
}));
vi.mock('next/cache', async (orig) => ({
  ...(await orig<typeof import('next/cache')>()),
  unstable_cache: (fn: (...a: unknown[]) => unknown) => fn,
}));

const RUNNER = '11111111-1111-4111-8111-111111111111';
const NEWBIE = '22222222-2222-4222-8222-222222222222';
const today = new Date().toISOString().slice(0, 10);

beforeEach(() => {
  denied = null;
  tables = {
    athletes: [
      { id: RUNNER, name: 'אלון כהן', avatar_url: null, group_id: 'g2', is_academy: false, created_at: '2026-01-01T00:00:00Z',
        status: 'active', approved: true, role: 'athlete', groups: { name: 'Group 2 - SUB 2:35' }, availability: 'active', availability_set_by: null },
      { id: NEWBIE, name: 'דנה לוי', avatar_url: null, group_id: null, is_academy: false, created_at: `${today}T05:00:00Z`,
        status: 'active', approved: true, role: 'athlete', groups: null, availability: 'injured', availability_set_by: 'self' },
    ],
    groups: [{ id: 'g2', name: 'Group 2 - SUB 2:35' }],
    weekly_plans: [],
    athlete_activities: [
      { id: 'a1', athlete_id: RUNNER, start_time: `${today}T04:30:00Z`, distance: 10000, duration: 3000, activity_type: 'running',
        average_pace: 300, laps: null },
    ],
    workout_feedback: [],
    activity_plan_matches: [],
    athlete_lists: [],
    athlete_list_members: [],
  };
});

const get = async (qs = '') => {
  const { GET } = await import('@/app/api/coach/roster/route');
  return GET(new Request(`http://x/api/coach/roster${qs}`, { headers: { authorization: 'Bearer t' } }));
};

describe('GET /api/coach/roster fits the iOS contract', () => {
  it('two runners (one in pack 2, one unassigned and injured) → the whole payload fits', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.json();
    expectIosContract('coach.roster', body);
    expect(body.runners).toHaveLength(2);
    const alon = body.runners.find((r: { id: string }) => r.id === RUNNER);
    expect(alon).toMatchObject({ squad: 2, groupId: 'g2', availability: 'active' });
    const dana = body.runners.find((r: { id: string }) => r.id === NEWBIE);
    expect(dana).toMatchObject({ squad: null, availability: 'injured' });
  });

  it('an empty club still fits (no runners, no squads)', async () => {
    tables.athletes = [];
    tables.athlete_activities = [];
    const body = await (await get()).json();
    expectIosContract('coach.roster', body);
    expect(body.runners).toEqual([]);
  });

  it('the staff gate answers first: a refused caller gets its status, no payload', async () => {
    denied = new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 });
    expect((await get()).status).toBe(403);
  });
});
