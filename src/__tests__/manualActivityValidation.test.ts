import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createMemoryDb } from './helpers/memory-db';

/**
 * Round 8 bug hunt (task 235): POST /api/athletes/activities/manual.
 *
 * - "2026-02-30" and "25:99" matched the old shape checks, built an invalid timestamp
 *   and came back as a 500 with the Postgres message in `details`.
 * - A run dated next month was accepted, and sat on that week's leaderboard and streak.
 * - 100,000 km in one manual entry was accepted.
 */
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig() as object),
  requireCallerForAthlete: async () => ({ denied: null, caller: { athleteId: 'a1', isStaff: false, isSuperUser: false } }),
}));
vi.mock('@/lib/shoes', () => ({ checkShoeAlert: async () => {} }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const { POST } = await import('@/app/api/athletes/activities/manual/route');

const post = (body: Record<string, unknown>) => POST(new NextRequest('http://x/api/athletes/activities/manual', { method: 'POST', body: JSON.stringify(body) }));
const ok = { athleteId: 'a1', date: '2026-11-27', distanceKm: 10, durationSeconds: 3000 };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-28T10:00:00Z'));
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'active_shoe_id'],
      athlete_activities: ['id', 'athlete_id', 'garmin_activity_id', 'source', 'activity_name', 'activity_type', 'start_time', 'distance', 'duration', 'average_pace', 'shoe_id'],
    },
    defaults: { athlete_activities: () => ({ id: 'new-1' }) },
  });
  db.tables.athletes.push({ id: 'a1', active_shoe_id: null });
});

describe('POST /api/athletes/activities/manual — input checks', () => {
  it('a valid run is saved with the wall-clock start time', async () => {
    const res = await post({ ...ok, time: '06:30' });
    expect(res.status).toBe(200);
    expect(db.tables.athlete_activities).toHaveLength(1);
    expect(db.tables.athlete_activities[0].start_time).toBe('2026-11-27T06:30:00');
  });

  it('a date that is not on the calendar is a 400, and nothing is written', async () => {
    for (const date of ['2026-02-30', '2026-13-01', '2026-11-31', '27/11/2026']) {
      const res = await post({ ...ok, date });
      expect(res.status, date).toBe(400);
    }
    expect(db.tables.athlete_activities).toHaveLength(0);
  });

  it('a future date is refused; tomorrow (a member abroad) is allowed', async () => {
    expect((await post({ ...ok, date: '2026-12-05' })).status).toBe(400);
    expect((await post({ ...ok, date: '2026-11-29' })).status).toBe(200);
  });

  it('an out-of-range time is a 400; no time or a junk shape still defaults to 07:00', async () => {
    expect((await post({ ...ok, time: '25:99' })).status).toBe(400);
    expect((await post({ ...ok, time: '12:60' })).status).toBe(400);
    expect((await post({ ...ok })).status).toBe(200);
    expect((await post({ ...ok, time: '7am' })).status).toBe(200);
    expect(db.tables.athlete_activities.map((r) => r.start_time.slice(11))).toEqual(['07:00:00', '07:00:00']);
  });

  it('absurd distances and durations are refused', async () => {
    expect((await post({ ...ok, distanceKm: 100000 })).status).toBe(400);
    expect((await post({ ...ok, durationSeconds: 49 * 3600 })).status).toBe(400);
    expect((await post({ ...ok, distanceKm: 300, durationSeconds: 48 * 3600 })).status).toBe(200);
  });

  it('a DB failure is a 500 without the database message', async () => {
    db = createMemoryDb({ schema: { athletes: ['id', 'active_shoe_id'] } });
    const res = await post(ok);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Failed to save activity' });
  });
});
