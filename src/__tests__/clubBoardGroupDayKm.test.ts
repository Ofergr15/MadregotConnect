import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectIosContract } from './helpers/ios-contract';
import { getActivityWeekStart, israelDateAnchor, addDaysToDateStr } from '@/lib/utils';

/**
 * The club board (GET /api/groups/leaderboard), day 13.12 #12, additive:
 *  - groupDayKm: pack id → seven day totals (km), MONDAY first, this activity week — stacked bars;
 *  - lastWeek: { weekStart, weekEnd, totalKm, groupKm, groupDayKm } — the Monday "new week" line.
 * Same roster as groupLeaderboards (opted-out members included; test accounts and pending out).
 */
let tables: Record<string, unknown[]> = {};
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const b: any = {};
      for (const m of ['eq', 'neq', 'gte', 'lte', 'in', 'or', 'order', 'range', 'returns', 'select']) b[m] = () => b;
      b.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: tables[table] ?? [], error: null }).then(ok);
      return b;
    },
  }),
}));
let testCaller = false;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'me' } }) }));
vi.mock('@/lib/athletes/test-caller-scope', () => ({ isTestCaller: async () => testCaller }));
vi.mock('next/cache', () => ({ unstable_cache: (fn: () => unknown) => fn, revalidateTag: () => {} }));
vi.mock('@/lib/athletes/test-accounts', async (orig) => ({ ...(await orig<object>()), testAccountIds: async () => new Set<string>() }));
vi.mock('@/lib/records/opt-out', async (orig) => ({ ...(await orig<object>()), leaderboardOptOutIds: async () => new Set(['b']) }));
let history: unknown[] = [];
vi.mock('@/lib/supabase/paginate', () => ({ fetchAllRows: async () => [], fetchAllRowsParallel: async () => history }));
vi.mock('@/lib/auth/pending-athletes', () => ({ isPendingAthlete: async () => false, seesPending: () => true, pendingAthleteIds: async () => new Set<string>() }));

const { GET } = await import('@/app/api/groups/leaderboard/route');
const { groupDayKmFor, lastWeekFor } = await import('@/lib/groups/board-days');
const get = async () => (await GET(new Request('http://x/api/groups/leaderboard'))).json();

const MON = getActivityWeekStart(israelDateAnchor());
const at = (day: string) => `${day}T07:00:00+00:00`;
const run = (athlete_id: string, day: string, m: number, activity_type: string | null = 'running') => ({ athlete_id, activity_type, distance: m, duration: m / 3, start_time: at(day) });

beforeEach(() => {
  testCaller = false;
  tables = {
    athletes: [
      { id: 'a', name: 'A', group_id: 'g1', gender: null, status: 'active' },
      { id: 'b', name: 'B', group_id: 'g1', gender: null, status: 'active' },   // opted out: still in the pack
      { id: 'c', name: 'C', group_id: 'g2', gender: null, status: 'active' },
      { id: 'd', name: 'D', group_id: null, gender: null, status: 'active' },   // no pack
    ],
    athlete_activities: [run('a', MON, 10000), run('b', MON, 5000), run('c', addDaysToDateStr(MON, 2), 8000), run('d', MON, 3000)],
    event_registrations: [],
  };
  const prev = addDaysToDateStr(MON, -7);
  history = [
    run('a', prev, 12000), run('c', addDaysToDateStr(prev, 6), 21100), run('d', prev, 4000),
    run('a', addDaysToDateStr(prev, 1), 9999, 'strength_training'),          // not a run
    run('a', addDaysToDateStr(prev, -1), 30000),                             // the week before: out
    ...(tables.athlete_activities as unknown[]),
  ];
});

describe('GET /api/groups/leaderboard — groupDayKm and lastWeek', () => {
  it('stacks this week by pack and day, Monday first, opted-out members included', async () => {
    const body = await get();
    expect(body.groupDayKm).toEqual({ g1: [15, 0, 0, 0, 0, 0, 0], g2: [0, 0, 8, 0, 0, 0, 0] });
    // A pack's bars add up to the rows the pack card already sums.
    const g1 = (body.groupLeaderboards.g1 as Array<{ distanceKm: number }>).reduce((s, e) => s + e.distanceKm, 0);
    expect(body.groupDayKm.g1.reduce((s: number, k: number) => s + k, 0)).toBeCloseTo(g1, 5);
    expectIosContract('groups.leaderboard', body);
  });

  it('lastWeek is the Monday–Sunday before, runs only, the whole club in totalKm', async () => {
    const { lastWeek } = await get();
    expect(lastWeek).toEqual({
      weekStart: addDaysToDateStr(MON, -7), weekEnd: addDaysToDateStr(MON, -1),
      totalKm: 37.1, groupKm: { g1: 12, g2: 21.1 },
      groupDayKm: { g1: [12, 0, 0, 0, 0, 0, 0], g2: [0, 0, 0, 0, 0, 0, 21.1] },
    });
  });

  it('the old fields are untouched, and a test-account caller gets the new ones empty', async () => {
    const body = await get();
    for (const k of ['leaderboard', 'leaderboardByStreak', 'leaderboardByRuns', 'leaderboardMonthly', 'leaderboardByEvents', 'groupLeaderboards', 'weekStart', 'monthStart']) expect(body).toHaveProperty(k);
    expect(body.weekStart).toBe(MON);
    testCaller = true;
    const t = await get();
    expect(t.groupDayKm).toEqual({});
    expect(t.lastWeek).toMatchObject({ totalKm: 0, groupKm: {}, groupDayKm: {} });
  });

  it('an empty club still sends both', async () => {
    tables = { athletes: [] };
    const body = await get();
    expect(body.groupDayKm).toEqual({});
    expect(body.lastWeek.totalKm).toBe(0);
    expectIosContract('groups.leaderboard', body);
  });
});

describe('board-days helpers', () => {
  it('drops rows outside the week, strength, zero distance and unknown members', () => {
    const groupOf = new Map<string, string | null>([['a', 'g1']]);
    const rows = [run('a', '2026-12-07', 1000), run('a', '2026-12-13', 2000), run('a', '2026-12-14', 9000), run('a', '2026-12-08', 500, 'strength_training'), run('a', '2026-12-09', 0), run('z', '2026-12-07', 7000)];
    expect(groupDayKmFor(rows, groupOf, '2026-12-07')).toEqual({ g1: [1, 0, 0, 0, 0, 0, 2] });
    expect(lastWeekFor(rows, groupOf, '2026-12-14').totalKm).toBe(3);
  });
});
