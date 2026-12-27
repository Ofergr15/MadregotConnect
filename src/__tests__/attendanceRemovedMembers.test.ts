import { beforeEach, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

// R134-06: whoever was removed is on neither roster and in no count; an empty status is a member.
const db = createMemoryDb({
  schema: {
    athletes: ['id', 'name', 'avatar_url', 'group_id', 'onboarding_status', 'approved', 'status'],
    groups: ['id', 'name'],
    workout_attendance: ['athlete_id', 'week_start_date', 'day_of_week', 'attending', 'group_label'],
    athlete_activities: ['athlete_id', 'activity_type', 'start_time'],
  },
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { email: 's@x', athleteId: 's1', isStaff: true, isSuperUser: false, role: 'coach' } }),
}));
const { GET } = await import('@/app/api/attendance/route');
const get = async (roster: string) => (await GET(new Request(`http://x/api/attendance?weekStart=2026-12-27&day=0&roster=${roster}`))).json();
const person = (id: string, status: string | null) => ({ id, name: id, avatar_url: null, group_id: null, onboarding_status: 'active', approved: true, status });
const answer = (athlete_id: string, attending: boolean) => ({ athlete_id, week_start_date: '2026-12-27', day_of_week: 0, attending, group_label: null });

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const t of Object.values(db.tables)) t.length = 0;
  db.tables.athletes.push(person('active', 'active'), person('empty', null), person('noWatch', 'disconnected'), person('goneYes', 'removed'), person('goneQuiet', 'removed'));
  db.tables.workout_attendance.push(answer('active', true), answer('empty', false), answer('goneYes', true));
});

it('the full roster', async () => {
  const r = await get('full');
  expect(r.roster.map((x: { athleteId: string }) => x.athleteId).sort()).toEqual(['active', 'empty', 'noWatch']);
  expect(r).toMatchObject({ goingCount: 1, notGoingCount: 1, noResponseCount: 1, total: 3 });
});
it('the month calendar counts the same people as the day', async () => {
  const { days } = await (await GET(new Request('http://x/api/attendance?calendar=1&from=2026-12-01&to=2026-12-31'))).json();
  expect(days).toEqual({ '2026-12-27': { going: 1, notGoing: 1, total: 2 } });
});
it('who answered', async () => {
  const r = await get('1');
  expect(r.attendance.map((x: { athleteId: string }) => x.athleteId).sort()).toEqual(['active', 'empty']);
  expect(r.goingCount).toBe(1);
});
