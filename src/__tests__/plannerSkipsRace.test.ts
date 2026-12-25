// The website's planner opens the week that GET /api/plans gives for one trainee, and saves over it. A race that staff
// wrote holds the club's days: it is never that week.
import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { isStaff: true, athleteId: 'coach' } }) }));
const { GET } = await import('@/app/api/plans/route');

const WEEK = '2026-12-13';
const row = (id: string, athlete_id: string | null, created_at: string, blob: object = {}, week = WEEK) =>
  ({ id, coach_id: COACH_ID, athlete_id, week_start_date: week, status: 'draft', created_at, parsed_workouts: { workouts: [], ...blob } });
const ids = async (query: string) => {
  const res = await GET(new NextRequest(`http://x/api/plans?coach_id=${COACH_ID}${query}`));
  return ((await res.json()).plans as Array<{ id: string }>).map((p) => p.id);
};

beforeEach(() => {
  db = createMemoryDb({ schema: { weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'status', 'created_at', 'parsed_workouts'] } });
});

it.each([['the race first', '2026-12-09T00:00:00Z'], ['the academy week first', '2026-12-12T00:00:00Z']])('%s: the week their coach wrote, the newest one', async (_, written) => {
  db.tables.weekly_plans.push(
    row('race', 'a', written, { manual: true, personalDays: [5] }), row('old', 'a', '2026-12-10T00:00:00Z'), row('own', 'a', '2026-12-11T00:00:00Z'),
    row('later', 'a', '2026-12-01T00:00:00Z', {}, '2026-12-20'), row('club', null, '2026-12-11T00:00:00Z'),
  );
  expect(await ids(`&athlete_id=a&week_start_date=${WEEK}`)).toEqual(['own', 'old']);
  expect(await ids('&athlete_id=a')).toEqual(['later', 'own', 'old']);
  expect(await ids(`&week_start_date=${WEEK}`)).toEqual(['club']);
});

it('only a race: an empty week', async () => {
  db.tables.weekly_plans.push(row('race', 'a', '2026-12-12T00:00:00Z', { manual: true }));
  expect(await ids(`&athlete_id=a&week_start_date=${WEEK}`)).toEqual([]);
});
