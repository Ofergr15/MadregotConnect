import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { COACH_ID } from '@/lib/constants';

// GET /api/plans may drop its athlete_id scope only when that column doesn't exist. Any other
// DB error must be a 500: the unscoped list holds other coaches' trainees' personal weeks.
type Result = { data: unknown[] | null; error: { code?: string; message: string } | null };
let scopedResult: Result;
let queries: { scoped: boolean; filters: Record<string, unknown> }[];
const UNSCOPED = [{ id: 'club' }, { id: 'someone-elses-trainee' }];

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => {
      const query = { scoped: false, filters: {} as Record<string, unknown> };
      queries.push(query);
      const filter = (column: string, value: unknown) => {
        if (column === 'athlete_id') query.scoped = true;
        query.filters[column] = value;
        return builder;
      };
      const builder = {
        select: () => builder,
        order: () => builder,
        eq: filter,
        is: filter,
        then: (resolve: (r: Result) => unknown) =>
          resolve(query.scoped ? scopedResult : { data: UNSCOPED, error: null }),
      };
      return builder;
    },
  }),
}));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<object>()),
  requireSession: async () => ({ ok: true, user: { athleteId: 'staff', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false, email: 's' } }),
}));
const plans = await import('@/app/api/plans/route');

const WEEK = '2026-12-13';
const get = (extra = '') =>
  plans.GET(new NextRequest(`http://x/api/plans?coach_id=${COACH_ID}&week_start_date=${WEEK}${extra}`));

beforeEach(() => {
  queries = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('GET /api/plans unscoped fallback', () => {
  it('missing athlete_id column → falls back, still narrowed to the coach and week', async () => {
    scopedResult = { data: null, error: { code: '42703', message: 'column weekly_plans.athlete_id does not exist' } };
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.json()).plans).toEqual(UNSCOPED.map((p) => ({ ...p, weekVersion: '//' })));
    expect(queries.map((q) => q.scoped)).toEqual([true, false]);
    expect(queries[1].filters).toEqual({ coach_id: COACH_ID, week_start_date: WEEK });
  });

  it.each([
    ['statement timeout', { code: '57014', message: 'canceling statement due to statement timeout' }],
    ['network failure without a code', { message: 'TypeError: fetch failed' }],
    ['error that only mentions athlete_id', { code: '22P02', message: 'invalid input syntax for athlete_id' }],
    ['a different missing column', { code: '42703', message: 'column weekly_plans.status does not exist' }],
  ])('%s → 500, no rows, no unscoped query', async (_name, error) => {
    for (const extra of ['', '&athlete_id=a1']) {
      queries = [];
      scopedResult = { data: null, error };
      const res = await get(extra);
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: 'Failed to fetch plans' });
      expect(queries.map((q) => q.scoped)).toEqual([true]);
    }
  });
});
