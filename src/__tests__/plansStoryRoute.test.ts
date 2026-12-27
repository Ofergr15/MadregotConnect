import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/**
 * GET /api/plans/story — the story text with all three packs' paces, read from the
 * club's plan for the week. Synthetic data only.
 */

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r),
}));

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { GET } = await import('@/app/api/plans/story/route');
const get = (q: string) => GET(new Request(`http://x/api/plans/story?${q}`));

const step = (min: number, max: number) => ({
  order: 0, type: 'interval', durationType: 'distance', durationValue: 5000,
  targetType: 'pace', targetPaceMinPerKm: min, targetPaceMaxPerKm: max,
});
const lane = (min: number, max: number) => ({ workouts: [{ workoutKey: 'k1', steps: [step(min, max)] }] });
const WEEK = '2026-12-13';

function seed(rows: Array<Record<string, unknown>>) {
  db = createMemoryDb({ schema: { weekly_plans: ['id', 'coach_id', 'week_start_date', 'athlete_id', 'parsed_workouts', 'created_at', 'status'] } });
  db.tables.weekly_plans.push(...rows);
}
const clubRow = (extra: Record<string, unknown> = {}) => ({
  id: 'p1', coach_id: COACH_ID, week_start_date: WEEK, athlete_id: null, status: 'pushed', created_at: '2026-12-10T08:00:00Z',
  parsed_workouts: { group1: lane(240, 250), group2: lane(260, 270), group3: lane(280, 290) }, ...extra,
});

beforeEach(() => {
  resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'a1' } });
  seed([clubRow()]);
});

describe('GET /api/plans/story', () => {
  it('passes the auth denial straight through', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: new Response(null, { status: 401 }) });
    expect((await get(`weekStart=${WEEK}&key=k1`)).status).toBe(401);
  });

  it('400 without a calendar-date weekStart or without a key', async () => {
    expect((await get(`key=k1`)).status).toBe(400);
    expect((await get(`weekStart=not-a-date&key=k1`)).status).toBe(400);
    expect((await get(`weekStart=${WEEK}`)).status).toBe(400);
  });

  it('404 when the week has no club plan', async () => {
    seed([]);
    expect((await get(`weekStart=${WEEK}&key=k1`)).status).toBe(404);
  });

  it('ignores an individual plan: only athlete_id IS NULL is the club week', async () => {
    seed([clubRow({ athlete_id: 'a9' })]);
    expect((await get(`weekStart=${WEEK}&key=k1`)).status).toBe(404);
  });

  it('404 when the session key is not in the plan', async () => {
    expect((await get(`weekStart=${WEEK}&key=nope`)).status).toBe(404);
  });

  it('answers with story text carrying the three packs in bracket notation', async () => {
    const res = await get(`weekStart=${WEEK}&key=k1&type=tempo&km=5&day=2`);
    expect(res.status).toBe(200);
    const { text } = await res.json();
    expect(typeof text).toBe('string');
    expect(text).toContain('(');
    expect(text).toContain('((');
  });

  it('a non-numeric day does not break the answer', async () => {
    expect((await get(`weekStart=${WEEK}&key=k1&day=abc`)).status).toBe(200);
  });
});
