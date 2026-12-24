import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { failingReads, filtersBy, type ReadCall } from './helpers/failing-reads';
import { COACH_ID } from '@/lib/constants';
import { rowLine } from '@/lib/academy/manage';
import type { AcademyMembersResponse } from '@/lib/academy/members';

/** GET /api/academy/members: runs that could not be read must not make the whole academy "inactive". */

const NOW = new Date('2026-12-16T08:00:00Z');
let db: ReturnType<typeof createMemoryDb>;
let fails: (table: string, calls: ReadCall[]) => boolean = () => false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => failingReads(db.client, (t, c) => fails(t, c)) }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({
  ...(await o<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'boss', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: true } }),
}));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ packCapacity: 20 }) }));
vi.mock('@/lib/academy/report', async (o) => ({
  ...(await o<typeof import('@/lib/academy/report')>()),
  computeAcademyWeekAdherence: async () => ({ athletes: [] }),
}));

const { GET } = await import('@/app/api/academy/members/route');
const get = () => GET(new Request('http://x/api/academy/members?weekStart=2026-12-13'));
const body = async () => (await (await get()).json()) as AcademyMembersResponse;
const one = (b: AcademyMembersResponse, id: string) => b.members.find((m) => m.athleteId === id)!;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  fails = () => false;
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'email', 'avatar_url', 'status', 'role', 'approved', 'group_id', 'garmin_auth', 'has_garmin', 'strava_auth', 'has_strava',
        'is_academy', 'created_at', 'academy_coach_id', 'academy_joined_on', 'academy_band_id', 'academy_pace_offset_sec', 'last_seen_at', 'extra_roles', 'coach_id', 'groups'],
      academy_bands: ['id', 'band_number', 'name', 'goal', 'pace_profile', 'active'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      athlete_activities: ['id', 'athlete_id', 'distance', 'duration', 'start_time', 'activity_type'],
      benchmark_results: ['id', 'coach_id', 'status'],
      weekly_plans: ['athlete_id', 'week_start_date', 'parsed_workouts'],
      academy_tests: ['athlete_id', 'status'],
    },
  });
  for (const id of ['runs', 'old']) {
    db.tables.athletes.push({ id, name: id, coach_id: COACH_ID, is_academy: true, approved: true, status: 'active', role: 'runner', garmin_auth: true, has_garmin: true, academy_joined_on: '2026-01-01' });
  }
  const run = (id: string, athlete_id: string, day: string) =>
    db.tables.athlete_activities.push({ id, athlete_id, distance: 10_000, duration: 3000, start_time: `${day}T06:00:00Z`, activity_type: 'running' });
  run('1', 'runs', '2026-12-14');
  run('2', 'runs', '2026-03-01');
  run('3', 'old', '2026-03-02');
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const allTime = (t: string, calls: ReadCall[]) => t === 'athlete_activities' && !filtersBy(calls, 'gte', 'start_time');

describe('GET /api/academy/members when a read fails', () => {
  it('everything read: nothing is missing', async () => {
    const b = await body();
    expect(b.missing).toBeUndefined();
    expect(one(b, 'runs')).toMatchObject({ weekKm: 10, weekRuns: 1, totalKm: 20, totalRuns: 2 });
    expect(one(b, 'runs')).not.toHaveProperty('totalsUnknown');
  });

  it('the runs of all time not read: the last weeks are, and only the totals are unknown', async () => {
    fails = allTime;
    const b = await body();
    expect(b.missing).toEqual(['totals']);
    const runs = one(b, 'runs');
    expect(runs).toMatchObject({ weekKm: 10, weekRuns: 1, totalsUnknown: true });
    expect(runs.attention).not.toContain('inactive');
    expect(runs.attention).not.toContain('no_runs');
    // No run in the last weeks: inactive is true. "Never ran" is not known, and is not said.
    const old = one(b, 'old');
    expect(old.attention).toContain('inactive');
    expect(rowLine(old, '2026-12-16').kind).not.toBe('never_ran');
    expect(rowLine({ ...old, totalsUnknown: undefined }, '2026-12-16').kind).toBe('never_ran');
  });

  it('no runs read at all, or no roster: an error, not an academy of inactive people or an empty one', async () => {
    fails = (t) => t === 'athlete_activities';
    expect((await get()).status).toBe(500);
    fails = (t) => t === 'athletes';
    expect((await get()).status).toBe(500);
  });

  it('bands and pending results are named', async () => {
    fails = (t) => t === 'academy_bands' || t === 'benchmark_results';
    expect([...(await body()).missing ?? []].sort()).toEqual(['bands', 'results']);
  });
});
