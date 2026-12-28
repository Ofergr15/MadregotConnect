import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * The academy home's week is Israel's. The server runs in UTC, where Sunday 00:00 to 02:00 in Israel is still Saturday:
 * for those hours the home counted the week that had just ended. Setting process.env.TZ puts this file in its own process.
 */
const mem = createMemoryDb({ schema: {
  athletes: ['id', 'name', 'is_academy', 'approved', 'status', 'role', 'extra_roles', 'availability', 'academy_pause_reason', 'academy_capacity', 'garmin_auth', 'created_at'],
  weekly_plans: ['id', 'athlete_id', 'week_start_date', 'created_at', 'parsed_workouts'],
  athlete_activities: ['id', 'athlete_id', 'activity_type', 'start_time', 'distance', 'duration', 'elevation_gain'],
} });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
vi.mock('@/lib/academy/trainee-coaches', () => ({ coachIdsByTrainee: async (_s: unknown, ids: string[]) => new Map(ids.map((i) => [i, ['dan']])) }));
vi.mock('@/lib/academy/last-words-server', () => ({ readLastWords: async () => new Map() }));

const originalTz = process.env.TZ;
beforeAll(() => {
  process.env.TZ = 'UTC';
  mem.tables.athletes.push({ id: 'noa', name: 'Noa', is_academy: true, approved: true, status: 'active', role: 'runner', extra_roles: [], created_at: '2026-06-01T00:00:00Z' });
  mem.tables.athlete_activities.push(
    { id: 'r1', athlete_id: 'noa', activity_type: 'running', start_time: '2026-12-26T07:00:00Z', distance: 12000, duration: 3600 },
    { id: 'r2', athlete_id: 'noa', activity_type: 'running', start_time: '2026-12-28T00:10:00Z', distance: 5000, duration: 1500 },
  );
});
afterAll(() => { if (originalTz === undefined) delete process.env.TZ; else process.env.TZ = originalTz; });

const weeks = async (iso: string) => {
  const { readHub } = await import('@/lib/academy/hub-server');
  const h = await readHub({ view: 'manager', views: ['manager'], callerId: 'boss', scope: null, now: new Date(iso) });
  return [h.weekStart, h.nextWeekStart];
};

describe('GET /api/academy/hub: which week it is, on a UTC server', () => {
  it.each([
    ['Saturday 23:59 in Israel', '2026-12-26T21:59:00Z', '2026-12-20', '2026-12-27'],
    ['Sunday 00:30 in Israel, still Saturday in UTC', '2026-12-26T22:30:00Z', '2026-12-27', '2027-01-03'],
    ['Sunday morning', '2026-12-27T08:00:00Z', '2026-12-27', '2027-01-03'],
    ['Sunday 00:30 after the new year', '2027-01-02T22:30:00Z', '2027-01-03', '2027-01-10'],
    ['Sunday 02:30 in summer (UTC+3)', '2026-07-04T23:30:00Z', '2026-07-05', '2026-07-12'],
  ])('%s', async (_n, iso, week, next) => {
    expect(new Date(iso).getTimezoneOffset()).toBe(0);
    expect(await weeks(iso)).toEqual([week, next]);
  }, 30_000); // the first one loads the whole hub
});

/** The trainee's own twelve weeks are the watch's weeks, Monday to Sunday: their night is the one between Sunday and Monday. */
describe('the trainee\'s own twelve weeks, on a UTC server', () => {
  const lastTwo = async (iso: string) => {
    const { readHub } = await import('@/lib/academy/hub-server');
    const h = await readHub({ view: 'trainee', views: ['trainee'], callerId: 'noa', scope: null, now: new Date(iso) });
    expect(h.me?.weeklyKm).toHaveLength(12);
    return h.me?.weeklyKm.slice(-2);
  };
  it.each([
    ['Sunday 00:30 in Israel: still the same watch week', '2026-12-26T22:30:00Z', [{ weekStart: '2026-12-14', km: 0 }, { weekStart: '2026-12-21', km: 12 }]],
    ['Monday 00:30 in Israel, still Sunday in UTC', '2026-12-27T22:30:00Z', [{ weekStart: '2026-12-21', km: 12 }, { weekStart: '2026-12-28', km: 5 }]],
    ['Monday morning', '2026-12-28T08:00:00Z', [{ weekStart: '2026-12-21', km: 12 }, { weekStart: '2026-12-28', km: 5 }]],
  ])('%s', async (_n, iso, want) => {
    expect(await lastTwo(iso)).toEqual(want);
  });
});
