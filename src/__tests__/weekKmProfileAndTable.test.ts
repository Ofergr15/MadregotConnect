import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { weekPlanUrl } from '@/lib/week-choice-client';
import { invalidateHeadline } from '@/lib/athletes/profile-headline';

/**
 * Card 103: one runner, one week, one number. The profile (its header and its stats) and the club's table are asked with the address the
 * website makes for `native_week_sun_sat` off and on. The clock is UTC, as on the server. Made-up people only.
 */
const originalTZ = process.env.TZ;
process.env.TZ = 'UTC';
const anyColumn = { includes: () => true } as unknown as string[];
const TABLES = ['athletes', 'groups', 'weekly_plans', 'athlete_activities', 'event_registrations', 'feed_items', 'app_settings', 'athlete_pr_overrides',
  'athlete_pr_exclusions', 'weekly_plan_versions', 'benchmark_results', 'activity_plan_matches'];
let mem: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
vi.mock('next/cache', () => ({ revalidateTag: () => {}, revalidatePath: () => {}, unstable_cache: (fn: unknown) => fn }));
const R = 'aaaaaaaa-0000-4000-8000-000000000001', G = 'bbbbbbbb-0000-4000-8000-000000000001';
const caller = { email: 'staff@example.com', isSuperUser: true, canApprove: true, isStaff: true, athleteId: null, role: 'admin', roles: ['admin'], isCoreRunner: false, groupId: null };
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }) }));

const ROUTES = {
  header: { path: `/api/athletes/${R}/headline`, load: () => import('@/app/api/athletes/[id]/headline/route') },
  stats: { path: `/api/athletes/${R}/stats?weeks=4`, load: () => import('@/app/api/athletes/[id]/stats/route') },
  table: { path: '/api/groups/leaderboard', load: () => import('@/app/api/groups/leaderboard/route') },
};
const read = async (name: keyof typeof ROUTES, sunday: boolean) => {
  const { GET } = await ROUTES[name].load() as { GET: (r: Request, c?: unknown) => Promise<Response> };
  const res = await GET(new Request(`http://x${weekPlanUrl(ROUTES[name].path, sunday)}`), { params: Promise.resolve({ id: R }) });
  expect(res.status, name).toBe(200);
  return res.json();
};
const run = (start: string, km: number, activity_type = 'running') => ({
  id: `${start}${activity_type}`, athlete_id: R, start_time: `${start}:00+00:00`, distance: km * 1000, duration: km * 300, moving_duration: null, average_pace: 300,
  average_hr: null, activity_type, activity_name: 'run', source: 'garmin', laps: null, splits: null, executed_workout: null, elevation_gain: 0, calories: 0,
});

beforeAll(async () => { vi.useFakeTimers({ toFake: ['Date'] }); for (const r of Object.values(ROUTES)) await r.load(); }, 60_000);
afterAll(() => { vi.useRealTimers(); process.env.TZ = originalTZ; });
beforeEach(() => {
  invalidateHeadline();
  mem = createMemoryDb({ schema: Object.fromEntries(TABLES.map((t) => [t, anyColumn])) });
  mem.tables.groups.push({ id: G, name: 'Pack', coach_id: COACH_ID } as never);
  mem.tables.athletes.push({ id: R, coach_id: COACH_ID, name: 'Runner R', group_id: G, gender: 'male', created_at: '2026-01-01T00:00:00Z', status: 'active', approved: true, role: 'athlete', notification_prefs: null } as never);
  // 2026-12-19 is a Saturday, 2026-12-20 a Sunday, 2026-12-21 a Monday. A ride is nobody's km.
  mem.tables.athlete_activities.push(...[run('2026-12-13T07:00', 3.04), run('2026-12-14T00:30', 5), run('2026-12-19T23:30', 12.26), run('2026-12-20T00:30', 18.33),
    run('2026-12-21T06:00', 7.07, 'treadmill_running'), run('2026-12-21T17:00', 40, 'cycling')] as never[]);
});

describe.each([
  ['Saturday 23:45', '2026-12-19T21:45:00Z', 17.3, 20.3],
  ['Sunday 00:45', '2026-12-19T22:45:00Z', 35.6, 18.3],
  ['Monday 08:00', '2026-12-21T06:00:00Z', 7.1, 25.4],
])('%s in Israel', (_n, now, monday, sunday) => {
  it.each([[false, monday], [true, sunday]])('native_week_sun_sat %s: %s km in the profile and in the table', async (on, km) => {
    vi.setSystemTime(new Date(now));
    // The table and the profile read what is there at that moment.
    const until = new Date(Date.parse(now) + 2 * 3_600_000).toISOString().slice(0, 16);
    mem.tables.athlete_activities = mem.tables.athlete_activities.filter((r) => String((r as { start_time: string }).start_time) <= until);
    const [header, stats, table] = [await read('header', on), await read('stats', on), await read('table', on)];
    expect(table.leaderboard.find((x: { id: string }) => x.id === R).distanceKm).toBe(km);
    expect(header.weekKm).toBe(km);
    expect(stats.thisWeek.km).toBe(km);
    expect([header.weekStart, stats.currentWeekStart]).toEqual([table.weekStart, table.weekStart]);
  });
});
