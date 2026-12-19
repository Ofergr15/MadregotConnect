import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { PACE_AT_HR_PERIODS, paceAtHrPoints } from '@/lib/fitness/pace-at-hr';

/**
 * Profile v5 (45.5), התקדמות: pace at HR on the shared range control's 4 / 12 / 26 weeks
 * (HANDOFF §4.1, §5). `?weeks=` is new; `?period=` keeps answering as before.
 */

// The real self-or-staff gate runs; only the session and the DB are faked.
let user: Record<string, unknown> | null = null;
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => (user ? { ok: true, user } : { ok: false, status: 401, error: 'Missing bearer token' }),
  authError: (r: { status: number; error: string }) => Response.json({ error: r.error }, { status: r.status }),
}));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
const member = (athleteId: string) => ({ email: `${athleteId}@x`, isSuperUser: false, canApprove: false, isStaff: false, athleteId, role: 'runner', isCoreRunner: false });
const SELF = member('a1');
const OTHER = member('a2');
const STAFF = { ...member('c1'), role: 'coach', isStaff: true };

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { GET } = await import('@/app/api/athletes/[id]/pace-at-hr/route');
const call = (query = '', id = 'a1') =>
  GET(new Request(`http://x/api/athletes/${id}/pace-at-hr${query}`, { headers: { authorization: 'Bearer t' } }), { params: Promise.resolve({ id }) });

beforeEach(() => {
  user = null;
  db = createMemoryDb({
    schema: {
      athlete_activities: ['id', 'athlete_id', 'start_time', 'activity_type', 'distance', 'duration', 'laps'],
      activity_plan_matches: ['activity_id', 'weekly_plan_id', 'workout_key', 'group_number'],
      weekly_plans: ['id', 'parsed_workouts'],
    },
  });
});

describe('paceAtHrPoints', () => {
  it('takes exactly 4, 12 and 26 weeks', () => {
    for (const w of [4, 12, 26]) expect(paceAtHrPoints(new URLSearchParams(`weeks=${w}`))).toBe(w);
  });
  it('weeks wins over period', () => {
    expect(paceAtHrPoints(new URLSearchParams('weeks=26&period=2m'))).toBe(26);
  });
  it('any other weeks value falls back to the period, then to 2m', () => {
    expect(paceAtHrPoints(new URLSearchParams('weeks=52&period=3m'))).toBe(PACE_AT_HR_PERIODS['3m']);
    expect(paceAtHrPoints(new URLSearchParams('weeks=abc'))).toBe(PACE_AT_HR_PERIODS['2m']);
    expect(paceAtHrPoints(new URLSearchParams(''))).toBe(PACE_AT_HR_PERIODS['2m']);
  });
  it('the old periods are unchanged', () => {
    expect(PACE_AT_HR_PERIODS).toEqual({ '3m': 13, '2m': 9, '1y': 52 });
  });
});

describe('GET /api/athletes/[id]/pace-at-hr?weeks=', () => {
  const lap = { distance: 1000, duration: 320, averageHR: 142 };
  const seed = () => {
    const today = new Date().toISOString().slice(0, 10);
    db.tables.athlete_activities.push({
      id: 'r1', athlete_id: 'a1', start_time: `${today}T05:00:00+00:00`, activity_type: 'running',
      distance: 8000, duration: 2560, laps: Array.from({ length: 8 }, () => lap),
    });
  };

  it('self: 200, one point a week for 26 weeks', async () => {
    user = SELF; seed();
    const res = await call('?weeks=26');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.bands[140]).toHaveLength(26);
  });

  it('12 and 4 weeks give 12 and 4 points', async () => {
    user = SELF; seed();
    expect((await (await call('?weeks=12')).json()).bands[140]).toHaveLength(12);
    expect((await (await call('?weeks=4')).json()).bands[140]).toHaveLength(4);
  });

  it('staff: 200', async () => {
    user = STAFF; seed();
    expect((await call('?weeks=4')).status).toBe(200);
  });

  it('another member: 403, and no activity is read', async () => {
    user = OTHER; seed();
    const res = await call('?weeks=12');
    expect(res.status).toBe(403);
    expect(db.log.filter((q) => q.table === 'athlete_activities')).toEqual([]);
  });

  it('signed out: 401', async () => {
    expect((await call('?weeks=12')).status).toBe(401);
  });
});
