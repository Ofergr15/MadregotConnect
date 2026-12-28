import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/**
 * GET /api/plans before the `athlete_id` migration: the scoped query fails on the missing
 * column (42703) and the route answers the unscoped list, so the planner keeps working.
 */
type Row = Record<string, any>;
type DbError = { code: string; message: string };

const BASE = ['id', 'coach_id', 'week_start_date', 'status', 'created_at', 'parsed_workouts', 'original_input'];
let db: ReturnType<typeof createMemoryDb>;
let hasAthleteId = true;
let outage: DbError | null = null;

// memory-db checks the selected columns but not the filtered ones; Postgres rejects both.
function from(table: string) {
  const q = db.client.from(table);
  const then = q.then.bind(q);
  q.then = (ok: any, bad: any) => then((res: unknown) => {
    if (outage) return { data: null, error: outage };
    const filters = db.log[db.log.length - 1].filters;
    if (!hasAthleteId && filters.some((f) => f.startsWith('athlete_id='))) {
      return { data: null, error: { code: '42703', message: `column ${table}.athlete_id does not exist` } };
    }
    return res;
  }).then(ok, bad);
  return q;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from }) }));

let isStaff = true;
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<object>()),
  requireSession: async () => ({ ok: true, user: { athleteId: 'me', role: isStaff ? 'coach' : 'runner', roles: [], isStaff, isSuperUser: false, email: 'x' } }),
}));
const { GET } = await import('@/app/api/plans/route');
const { NextRequest } = await import('next/server');

const get = async (params: Record<string, string> = {}) => {
  const res = await GET(new NextRequest(`http://x/api/plans?${new URLSearchParams({ coach_id: COACH_ID, ...params })}`));
  return { status: res.status, body: await res.json() };
};
const ids = (body: { plans: Row[] }) => body.plans.map((p) => p.id);
const queries = () => db.log.map((l) => l.filters);

function setup(migrated: boolean) {
  hasAthleteId = migrated;
  db = createMemoryDb({ schema: { weekly_plans: migrated ? [...BASE, 'athlete_id'] : BASE } });
  const row = (id: string, week_start_date: string, extra: Row = {}): Row => ({
    id, coach_id: COACH_ID, week_start_date, status: 'pushed', created_at: '2026-11-01T10:00:00Z',
    parsed_workouts: { workouts: [] }, original_input: 'raw paste', ...extra,
  });
  db.tables.weekly_plans.push(
    row('w1', '2026-11-08'),
    row('w3', '2026-11-22'),
    row('w2', '2026-11-15'),
    row('foreign', '2026-11-15', { coach_id: 'someone-else' }),
  );
  if (migrated) {
    for (const r of db.tables.weekly_plans) r.athlete_id = null;
    db.tables.weekly_plans.push(row('mine', '2026-11-15', { athlete_id: 'a1' }), row('other', '2026-11-15', { athlete_id: 'a2' }));
  }
}

beforeEach(() => {
  isStaff = true;
  outage = null;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

describe('GET /api/plans without the athlete_id column', () => {
  beforeEach(() => setup(false));

  it('answers the unscoped list, newest week first, after the scoped query fails', async () => {
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(ids(body)).toEqual(['w3', 'w2', 'w1']);
    expect(queries()).toEqual([
      [`coach_id=eq.${COACH_ID}`, 'athlete_id=is.null'],
      [`coach_id=eq.${COACH_ID}`],
    ]);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('falls back for an athlete_id request too', async () => {
    const { status, body } = await get({ athlete_id: 'a1' });
    expect(status).toBe(200);
    expect(ids(body)).toEqual(['w3', 'w2', 'w1']);
    expect(queries()[0]).toContain('athlete_id=eq.a1');
    expect(queries()[1]).toEqual([`coach_id=eq.${COACH_ID}`]);
  });

  it('still narrows the fallback by week_start_date', async () => {
    const { body } = await get({ week_start_date: '2026-11-15' });
    expect(ids(body)).toEqual(['w2']);
    expect(queries()).toHaveLength(2);
  });

  it('never selects athlete_id or original_input', async () => {
    const { body } = await get();
    for (const l of db.log) expect(l.columns).not.toMatch(/athlete_id|original_input/);
    expect(Object.keys(body.plans[0]).sort()).toEqual(['coach_id', 'created_at', 'id', 'parsed_workouts', 'status', 'weekVersion', 'week_start_date']);
  });

  it('refuses a non-staff caller before any query', async () => {
    isStaff = false;
    expect((await get()).status).toBe(403);
    expect(db.log).toHaveLength(0);
  });
});

describe('GET /api/plans with the athlete_id column', () => {
  beforeEach(() => setup(true));

  it('answers the group list from one scoped query, without personal weeks', async () => {
    const { body } = await get();
    expect(ids(body)).toEqual(['w3', 'w2', 'w1']);
    expect(queries()).toHaveLength(1);
  });

  it('answers only the weeks of the athlete asked for', async () => {
    const { body } = await get({ athlete_id: 'a1' });
    expect(ids(body)).toEqual(['mine']);
    expect(queries()).toHaveLength(1);
  });

  it('an empty scoped result is an answer, not a reason to fall back', async () => {
    const { status, body } = await get({ athlete_id: 'nobody' });
    expect(status).toBe(200);
    expect(body).toEqual({ plans: [] });
    expect(queries()).toHaveLength(1);
  });

  // Was "falls back, then 500s when the fallback fails too": any error dropped the athlete
  // scope, so an outage that cleared after the first query served every trainee's personal
  // week (native#329). Only a missing athlete_id column may fall back now.
  it.each([
    ['statement timeout', { code: '57014', message: 'canceling statement due to statement timeout' }],
    ['connection timeout', { code: 'ETIMEDOUT', message: 'connect ETIMEDOUT' }],
    ['network failure', { code: '', message: 'TypeError: fetch failed' }],
  ])('%s → 500 from the one scoped query, never the unscoped list', async (_name, error) => {
    for (const params of [{}, { athlete_id: 'a1' }] as Record<string, string>[]) {
      db.log.length = 0;
      outage = error;
      const { status, body } = await get(params);
      expect(status).toBe(500);
      expect(body).toEqual({ error: 'Failed to fetch plans' });
      expect(queries()).toHaveLength(1);
      expect(queries()[0]).toContain(params.athlete_id ? 'athlete_id=eq.a1' : 'athlete_id=is.null');
      expect(console.error).toHaveBeenCalledWith('Error fetching plans:', error.code || 'network'); // the code only
    }
  });
});
