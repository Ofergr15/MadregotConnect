import { beforeEach, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

// R131-03: a runner's own answer that could not be read is a 500, not "has not answered".

let broken = false;
const db = createMemoryDb({
  schema: { workout_attendance: ['athlete_id', 'week_start_date', 'day_of_week', 'attending', 'group_label'] },
  fail: () => (broken ? { code: '57014', message: 'PRIVATE canceling statement' } : null),
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { email: 'a@x', athleteId: 'a1', isStaff: false, isSuperUser: false, role: 'athlete' } }),
}));
const { GET } = await import('@/app/api/attendance/route');
const get = async () => {
  const res = await GET(new Request('http://x/api/attendance?weekStart=2026-12-20&day=2&athleteId=a1'));
  return { status: res.status, body: await res.json() };
};
beforeEach(() => { broken = false; db.tables.workout_attendance.length = 0; vi.spyOn(console, 'error').mockImplementation(() => {}); });

it('not read: 500, with no "rsvp" and no database text', async () => {
  broken = true;
  const r = await get();
  expect(r.status).toBe(500);
  expect(r.body).not.toHaveProperty('rsvp');
  expect(JSON.stringify(r.body)).not.toContain('PRIVATE');
});

it('no answer yet is null, and an answer is the answer', async () => {
  expect(await get()).toEqual({ status: 200, body: { rsvp: null } });
  db.tables.workout_attendance.push({ athlete_id: 'a1', week_start_date: '2026-12-20', day_of_week: 2, attending: false, group_label: null });
  expect(await get()).toEqual({ status: 200, body: { rsvp: { attending: false, groupLabel: null } } });
});
