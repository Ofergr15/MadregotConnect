import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * R130-05: "15 minutes late" on a session of 05:00, and then its hour is changed to 05:30: every card said 05:45.
 * A new hour clears the notice in the same write; the same hour saved again keeps it. Real routes, one database.
 */
vi.useFakeTimers({ toFake: ['Date'] });
afterAll(() => { vi.useRealTimers(); });
const push = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { athleteId: 'me', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: true } }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'me', isStaff: true } }) }));
vi.mock('@/lib/workouts/library', () => ({ saveWorkoutsToLibrary: async () => {} }));
vi.mock('@/lib/day-session/server', async (orig) => ({
  ...(await orig<object>()), lateRecipients: async () => ['a1'], daySessionRecipients: async () => [],
  sendLatePush: async (...a: unknown[]) => { push.calls.push(a); return 1; }, sendDaySessionPush: async (...a: unknown[]) => { push.calls.push(a); return 1; },
}));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
const route = await import('@/app/api/day-session/route');
const lateRoute = await import('@/app/api/day-session/late/route');

const DATE = '2030-01-15';
const put = async (over: object = {}) => {
  vi.setSystemTime(Date.now() + 60_000);
  const r = await route.PUT(new Request('http://x/api/day-session', { method: 'PUT', body: JSON.stringify({ date: DATE, startTime: '05:00', place: 'Park', quickText: '6x1000', nutrition: [], publish: true, notify: false, ...over }) }));
  return { status: r.status, session: (await r.json()).session };
};
const banner = async () => (await (await lateRoute.GET(new Request(`http://x/api/day-session/late?date=${DATE}`))).json()).late;
beforeEach(async () => {
  vi.setSystemTime(new Date('2030-01-14T08:00:00Z'));
  db = createMemoryDb({ schema: SCHEMA, unique: { day_sessions: [['session_date']] }, defaults: { day_sessions: () => ({ id: uid() }) } });
  await put();
  const r = await lateRoute.POST(new Request('http://x/api/day-session/late', { method: 'POST', body: JSON.stringify({ date: DATE, minutes: 15, note: 'traffic' }) }));
  expect(r.status).toBe(200);
  // As Postgres gives a `time` back.
  db.tables.day_sessions[0].start_time = '05:00:00';
  push.calls.length = 0;
});

describe('the late notice and the hour', () => {
  it.each([['05:30', '05:30'], ['', null]])('another hour (%j) clears it, in the save and for every reader, and tells nobody', async (startTime, stored) => {
    expect((await banner()).startsAt).toBe('05:15');
    const seen = db.tables.day_sessions[0].updated_at;
    const { status, session } = await put({ startTime, updatedAt: seen });
    expect(status).toBe(200);
    expect(session).toMatchObject({ startTime: stored, late: null });
    expect(await banner()).toBeNull();
    expect(db.tables.day_sessions[0]).toMatchObject({ late_minutes: null, late_note: null, late_at: null });
    expect(push.calls).toEqual([]);
  });

  it('the same hour saved again, with another place, keeps it', async () => {
    const { session } = await put({ place: 'Track' });
    expect(session).toMatchObject({ place: 'Track', late: { minutes: 15, note: 'traffic' } });
    expect((await banner()).startsAt).toBe('05:15');
  });

  it('a save that is refused clears nothing', async () => {
    const seen = db.tables.day_sessions[0].updated_at;
    await put({ place: 'Theirs' });
    expect((await put({ startTime: '05:30', updatedAt: seen })).status).toBe(409);
    expect((await banner()).startsAt).toBe('05:15');
  });
});
