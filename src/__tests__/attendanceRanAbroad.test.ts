// T-08: whoever answered "coming" and then ran abroad that day did not come to practice.
import { beforeEach, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'c', isStaff: true, isSuperUser: false, role: 'coach' } }),
}));
const { GET } = await import('@/app/api/attendance/route');

const NY = [40.78, -73.97] as const, TEL_AVIV = [32.1, 34.78] as const, EILAT = [29.55, 34.95] as const;
let n = 0;
const run = (athlete_id: string, start_time: string, at: readonly [number, number] | null) =>
  db.tables.athlete_activities.push({ id: `r${++n}`, athlete_id, activity_type: 'running', start_time, start_lat: at?.[0] ?? null, start_lng: at?.[1] ?? null });

beforeEach(() => {
  db = createMemoryDb({ schema: {
    athletes: ['id', 'name', 'avatar_url', 'group_id', 'onboarding_status', 'approved', 'status'], groups: ['id', 'name'],
    workout_attendance: ['id', 'athlete_id', 'attending', 'group_label', 'week_start_date', 'day_of_week'],
    athlete_activities: ['id', 'athlete_id', 'activity_type', 'start_time', 'start_lat', 'start_lng'],
  } });
  for (const id of ['ny', 'home', 'eilat', 'treadmill', 'both', 'late']) {
    db.tables.athletes.push({ id, name: id, avatar_url: null, group_id: null, onboarding_status: 'complete', approved: true, status: 'active' });
    db.tables.workout_attendance.push({ id: `a-${id}`, athlete_id: id, attending: true, group_label: null, week_start_date: '2026-12-20', day_of_week: 2 });
  }
});

it('a run that began abroad is not the practice; one in Israel, or with no place, is as before', async () => {
  run('ny', '2026-12-22T23:30:00Z', NY);              // 23:30 on the day, by the watch in New York
  run('home', '2026-12-22T23:30:00Z', TEL_AVIV);      // the same hour on the watch, in Israel
  run('eilat', '2026-12-22T06:00:00Z', EILAT);
  run('treadmill', '2026-12-22T06:00:00Z', null);
  run('both', '2026-12-22T06:00:00Z', TEL_AVIV); run('both', '2026-12-22T22:00:00Z', NY);
  run('late', '2026-12-23T00:30:00Z', TEL_AVIV);      // after midnight: another day, as before
  const res = await GET(new Request('http://x/api/attendance?roster=full&weekStart=2026-12-20&day=2'));
  const body = await res.json();
  expect(Object.fromEntries(body.roster.map((r: { athleteId: string; confirmed: boolean }) => [r.athleteId, r.confirmed])))
    .toEqual({ ny: false, home: true, eilat: true, treadmill: true, both: true, late: false });
  expect(body.confirmedCount).toBe(4);
  expect(JSON.stringify(body)).not.toMatch(/start_l|73\.97/);
});
