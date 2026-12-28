import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { failingReads, filtersBy, type ReadCall } from './helpers/failing-reads';
import { COACH_ID } from '@/lib/constants';
import { clearYouthCache } from '@/lib/youth/world';
import { rowLine } from '@/lib/academy/manage';
import type { AcademyMembersResponse } from '@/lib/academy/members';

/** GET /api/academy/members: runs that could not be read must not make the whole academy "inactive". */

const NOW = new Date('2026-12-16T08:00:00Z');
let db: ReturnType<typeof createMemoryDb>;
let fails: (table: string, calls: ReadCall[]) => boolean = () => false;
const BOSS = { athleteId: 'boss', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: true };
let caller = BOSS;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => failingReads(db.client, (t, c) => fails(t, c)) }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({
  ...(await o<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));
let online: string[] = [];
let choice: string[] = [];
vi.mock('@/lib/features/server', async (o) => ({
  ...(await o<typeof import('@/lib/features/server')>()),
  isFeatureEnabled: async (f: string, id: string) => (f === 'native_academy_online' && online.includes(id)) || (f === 'academy_track_choice' && choice.includes(id)),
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
  caller = BOSS;
  online = [];
  choice = [];
  clearYouthCache();
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'email', 'avatar_url', 'status', 'role', 'approved', 'group_id', 'garmin_auth', 'has_garmin', 'strava_auth', 'has_strava',
        'is_academy', 'created_at', 'academy_coach_id', 'academy_joined_on', 'academy_band_id', 'academy_pace_offset_sec', 'last_seen_at', 'extra_roles', 'coach_id', 'groups', 'academy_track', 'is_youth',
        'availability', 'availability_set_by', 'availability_since', 'academy_pause_reason'],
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

describe('F-11: who is counted', () => {
  // One of each, beside the two trainees: waiting, left the club, disconnected, and one whose approval was never written.
  const more = (id: string, o: object) => db.tables.athletes.push({ id, name: id, coach_id: COACH_ID, is_academy: true, approved: true, status: 'active', role: 'runner', academy_joined_on: '2026-01-01', ...o });
  beforeEach(() => {
    more('waiting', { approved: false, status: 'invited' });
    more('left', { status: 'removed' });
    more('off', { status: 'disconnected' });
    more('unset', { approved: null });
  });
  it('the totals count the trainees; the list adds only the people waiting', async () => {
    const b = await body();
    expect(b.members.map((m) => m.athleteId).sort()).toEqual(['old', 'runs', 'unset', 'waiting']);
    expect(b.team).toMatchObject({ members: 3, approved: 3, activeThisWeek: 1 });
    expect(b.groups.reduce((n, g) => n + g.members, 0)).toBe(3);
    expect(b.coaches.find((c) => c.coachId === null)?.trainees).toBe(3);
    expect(b.pending.registrations).toBe(1);
  });
  it('waiting results count one that staff rejected and that came back (stored as recheck), not a rejected one', async () => {
    db.tables.benchmark_results.push({ id: 'w', coach_id: COACH_ID, status: 'pending' }, { id: 'back', coach_id: COACH_ID, status: 'recheck' },
      { id: 'no', coach_id: COACH_ID, status: 'rejected' }, { id: 'yes', coach_id: COACH_ID, status: 'approved' });
    expect((await body()).pending.results).toBe(2);
  });
  it('and it is the rule of the summary', async () => {
    const { isRosterTrainee } = await import('@/lib/academy/report');
    expect((await body()).team.members).toBe(db.tables.athletes.filter((a) => isRosterTrainee(a)).length);
  });
});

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

describe('GET /api/academy/members: the online track', () => {
  const trackRead = (_: string, calls: ReadCall[]) => calls.some(([m, a]) => m === 'select' && String(a[0]).includes('academy_track'));
  const tracks = async () => Object.fromEntries((await body()).members.map((m) => [m.athleteId, m.academyTrack]));
  beforeEach(() => { db.tables.athletes.find((a) => a.id === 'old')!.academy_track = 'online'; });

  it('is not sent, nor read, while both switches are off for the caller', async () => {
    const asked: string[] = [];
    fails = (t, c) => { if (trackRead(t, c)) asked.push(t); return false; };
    for (const m of (await body()).members) expect(m).not.toHaveProperty('academyTrack');
    expect(asked).toEqual([]);
  });

  it('is sent where it is on; nobody chose is null, not frontal', async () => {
    online = ['boss'];
    expect(await tracks()).toEqual({ runs: null, old: 'online' });
    db.tables.athletes.find((a) => a.id === 'runs')!.academy_track = 'frontal';
    expect(await tracks()).toEqual({ runs: 'frontal', old: 'online' });
  });

  it('a manager who may choose gets it while the online academy is closed; a coach does not', async () => {
    choice = ['boss', 'coach'];
    expect(await tracks()).toEqual({ runs: null, old: 'online' });
    caller = { athleteId: 'coach', role: 'academy_coach', roles: ['academy_coach'], isStaff: true, isSuperUser: false };
    db.tables.athletes.find((a) => a.id === 'old')!.academy_coach_id = 'coach';
    db.tables.academy_trainee_coaches.push({ athlete_id: 'old', coach_id: 'coach', since: '2026-01-01', created_at: '2026-01-01' });
    const b = await body();
    expect(b.members.map((m) => m.athleteId)).toEqual(['old']);
    expect(b.members[0]).not.toHaveProperty('academyTrack');
  });

  it('an under-21 member is not among those to choose for', async () => {
    choice = ['boss'];
    for (const held of [{ is_youth: true }, { is_youth: false, role: 'u21' }, { role: 'runner', extra_roles: ['u21'] }]) {
      Object.assign(db.tables.athletes.find((a) => a.id === 'runs')!, held);
      const b = await body();
      expect(one(b, 'runs')).not.toHaveProperty('academyTrack');
      expect(one(b, 'runs').academyTrackOff).toBe('u21');
      expect(one(b, 'old').academyTrack).toBe('online');
      expect(one(b, 'old')).not.toHaveProperty('academyTrackOff');
    }
  });

  it('a coach gets it for their own trainees only', async () => {
    caller = { athleteId: 'coach', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false };
    online = ['coach'];
    db.tables.athletes.find((a) => a.id === 'old')!.academy_coach_id = 'coach';
    db.tables.academy_trainee_coaches.push({ athlete_id: 'old', coach_id: 'coach', since: '2026-01-01', created_at: '2026-01-01' });
    expect(await tracks()).toEqual({ old: 'online' });
  });

  it('could not be read: the list stands and no track is guessed', async () => {
    online = ['boss'];
    fails = trackRead;
    const b = await body();
    expect(b.members).toHaveLength(2);
    for (const m of b.members) expect(m).not.toHaveProperty('academyTrack');
  });
});

describe('whether a trainee can have several coaches', () => {
  it('read: true; not read: left out, never "the database update is missing"', async () => {
    expect((await body()).multiCoach).toBe(true);
    fails = (t, c) => t === 'academy_trainee_coaches' && c.some(([m]) => m === 'limit');
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).not.toHaveProperty('multiCoach');
  });
});

describe('a break with days', () => {
  it('is on the member, until it is over; not read is said', async () => {
    Object.assign(db.tables.athletes[0], { availability: 'paused', academy_pause_reason: JSON.stringify({ break: 'trip', from: '2026-12-14', until: '2026-12-16' }) });
    const b = await body();
    expect(one(b, 'runs')).toMatchObject({ availability: 'paused', availabilityFrom: '2026-12-14', availabilityUntil: '2026-12-16', breakType: 'trip' });
    expect(one(b, 'old')).not.toHaveProperty('availability');
    vi.setSystemTime(new Date('2026-12-17T08:00:00Z'));
    expect(one(await body(), 'runs')).not.toHaveProperty('availability');
    fails = (t, calls) => t === 'athletes' && JSON.stringify(calls).includes('academy_pause_reason');
    expect(await body()).toMatchObject({ availabilityUnread: true });
  });
});
