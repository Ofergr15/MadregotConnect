// The App Review group is a row in `groups` and is not one of the club's packs. The run page, the similar
// runs and the pack history counted it, so a run was graded against another pack's paces than its watch got.
// The real routes and readers on an in-memory database, synthetic people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

const RUN = '00000000-0000-4000-8000-0000000000aa';
const DAY = '2026-11-19';
const state = vi.hoisted(() => ({ groupsDown: false, packs: [] as number[] }));
const mem = createMemoryDb({
  schema: {
    athletes: ['id', 'name', 'avatar_url', 'group_id', 'status', 'approved', 'is_test_account', 'hr_trace_public', 'birth_date', 'gender'],
    groups: ['id', 'name', 'pace_profile', 'coach_id'],
    athlete_pack_history: ['id', 'athlete_id', 'group_id', 'from_date', 'created_at'],
    pack_attendance: ['id', 'athlete_id', 'session_date', 'pack_id', 'status', 'source'],
    athlete_activities: ['id', 'athlete_id', 'start_time', 'activity_name', 'activity_type', 'distance', 'duration', 'moving_duration', 'elapsed_duration',
      'average_pace', 'average_hr', 'max_hr', 'calories', 'elevation_gain', 'start_lat', 'start_lng', 'laps', 'splits', 'gps_points', 'has_polyline', 'executed_workout',
      'training_effect', 'source', 'strava_activity_id', 'garmin_activity_id', 'avg_cadence', 'avg_stride_length', 'vo2max', 'lap_count', 'location_name',
      'perceived_rpe', 'perceived_feel', 'shoe_id', 'exercise_sets', 'strength_hr', 'suffer_score', 'strava_gpx_url', 'strava_private'],
    feed_items: ['id', 'activity_id', 'visibility', 'payload'],
  },
  fail: (q) => (state.groupsDown && q.table === 'groups' ? { message: 'down' } : null),
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({
  ...(await o<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'coach', isStaff: true, isSuperUser: false } }),
}));
vi.mock('@/lib/garmin/stream-store', () => ({ loadActivityStream: async () => null }));
// Which pack's paces each screen grades with: the last argument of its reader.
vi.mock('@/lib/run-analysis/workout', async (o) => {
  const real = await o<typeof import('@/lib/run-analysis/workout')>();
  return { ...real, readWorkout: (...a: Parameters<typeof real.readWorkout>) => { state.packs.push(a[2]); return real.readWorkout(...a); } };
});
vi.mock('@/lib/activities/rep-target', async (o) => ({
  ...(await o<typeof import('@/lib/activities/rep-target')>()),
  repTarget: (_executed: unknown, pack: number) => { state.packs.push(pack); return null; },
}));

const routes = {
  analysis: async () => (await import('@/app/api/activities/analysis/route')).GET(new Request(`http://x/api/activities/analysis?activityId=${RUN}`)),
  details: async () => (await import('@/app/api/activities/details/route')).GET(new Request(`http://x/api/activities/details?activityId=${RUN}`)),
  similar: async () => (await import('@/app/api/activities/similar/route')).GET(new Request(`http://x/api/activities/similar?id=${RUN}`)),
};
const { loadAttendedLanes, loadPackLanes } = await import('@/lib/groups/pack-history');

// Names the name rule can't read: only the goal can say which pack it is.
const group = (id: string, goal: string | null) => mem.tables.groups.push({ id, name: `pack ${id}`, coach_id: COACH_ID, pace_profile: goal ? { marathonGoal: goal } : {} });
const runner = (id: string, groupId: string | null, test = false) => mem.tables.athletes.push({ id, name: id, group_id: groupId, status: 'active', approved: true, is_test_account: test });
async function openRun(route: keyof typeof routes, athlete: string): Promise<void> {
  mem.tables.athlete_activities.length = 0;
  mem.tables.athlete_activities.push({ id: RUN, athlete_id: athlete, start_time: `${DAY}T06:00:00+00:00`, activity_type: 'running', distance: 5000, duration: 1500, laps: [], source: 'garmin' });
  state.packs = [];
  expect((await routes[route]()).status).toBe(200);
}
/** The pack (1-3) the screen graded a run of this runner with. */
async function gradedAs(route: keyof typeof routes, athlete: string): Promise<number> {
  await openRun(route, athlete);
  expect(new Set(state.packs).size).toBe(1);
  return state.packs[0] + 1;
}

beforeEach(() => {
  for (const t of Object.values(mem.tables)) t.length = 0;
  state.groupsDown = false;
  group('slow', 'SUB 2:45'); group('fast', 'SUB 2:30'); group('mid', 'SUB 2:35');
  runner('f', 'fast'); runner('m', 'mid'); runner('s', 'slow'); runner('none', null); runner('reviewer', 'review', true);
});

const GOALS: Array<[string, string | null]> = [['faster than all', '2:00'], ['between two packs', '2:32'], ['none', null]];

describe.each(Object.keys(routes) as Array<keyof typeof routes>)('%s: the review group is no pack', (route) => {
  it.each(GOALS)('its goal %s', async (_n, goal) => {
    group('review', goal);
    expect([await gradedAs(route, 'f'), await gradedAs(route, 'm'), await gradedAs(route, 's'), await gradedAs(route, 'none')]).toEqual([1, 2, 3, 2]);
  });

  it('with a real runner in it, it is a pack', async () => {
    group('review', '2:00'); runner('real', 'review');
    expect([await gradedAs(route, 'real'), await gradedAs(route, 'f')]).toEqual([1, 2]);
  });

  // It was graded by the middle pack. runGradePackUnread.test.ts reads the answers themselves.
  it("the packs can't be read: the screen opens, and the middle pack's paces are not used", async () => {
    state.groupsDown = true;
    await openRun(route, 'f');
    expect(state.packs).not.toContain(1);
  });
});

describe('the pack history: the review group is no pack', () => {
  it.each(GOALS)('its goal %s: the lane of a run, now and before a move', async (_n, goal) => {
    group('review', goal);
    mem.tables.athlete_pack_history.push({ id: 'h1', athlete_id: 'm', group_id: 'slow', from_date: '2000-01-01' }, { id: 'h2', athlete_id: 'm', group_id: 'mid', from_date: '2026-11-01' });
    const lane = await loadPackLanes(mem.client as never, ['f', 'm', 's', 'none', 'reviewer']);
    expect([lane('f', DAY), lane('m', DAY), lane('m', '2026-10-01'), lane('s', DAY), lane('none', DAY), lane('reviewer', DAY)]).toEqual([1, 2, 3, 3, 2, 2]);
  });

  it.each(GOALS)('its goal %s: the lane a leader marked somebody present with', async (_n, goal) => {
    group('review', goal);
    mem.tables.pack_attendance.push({ id: 'p1', athlete_id: 'f', session_date: DAY, pack_id: 'slow', status: 'present', source: 'leader' });
    expect((await loadAttendedLanes(mem.client as never, ['f'], [DAY]))('f', DAY)).toBe(3);
  });
});
