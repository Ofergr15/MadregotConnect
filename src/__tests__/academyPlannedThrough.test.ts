import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb, type Tables } from './perf-budget/fake-db';
import { COACH_ID } from '@/lib/constants';
import {
  PLANNED_THROUGH_FEATURE, PLANNED_THROUGH_LOOKBACK_WEEKS, plannedAheadCount, plannedThroughByAthlete, plannedThroughSince,
} from '@/lib/academy/planned-through';
import { FEATURES } from '@/lib/features/flags';

/**
 * "מתוכנן עד" on GET /api/academy/members (native screen 7, MgmtModule.plannedThrough).
 * Pure rule first, then the route against the in-memory db the response-size budget uses:
 * the field reaches only callers who already receive that member, and only with the flag.
 */

const NOW = new Date('2026-12-16T10:00:00Z'); // a Wednesday; plan week 2026-12-13 … 2026-12-19
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const MANAGER = id(1);
const ACADEMY_COACH = id(2);
const CLUB_COACH = id(3);
const T1 = id(10);   // academy trainee of ACADEMY_COACH, planned ahead
const T2 = id(11);   // academy trainee without a coach, plan ran out
const RUNNER = id(20); // club runner, not academy

describe('plannedThroughByAthlete (pure)', () => {
  it('the Saturday of the latest personal week, per trainee', () => {
    const m = plannedThroughByAthlete([
      { athlete_id: T1, week_start_date: '2026-12-13' },
      { athlete_id: T1, week_start_date: '2026-12-27' },
      { athlete_id: T1, week_start_date: '2026-12-20' },
      { athlete_id: T2, week_start_date: '2026-11-01' },
    ]);
    expect(m.get(T1)).toBe('2027-01-02');
    expect(m.get(T2)).toBe('2026-11-07');
  });

  it('ignores the club week (no athlete) and unreadable dates', () => {
    const m = plannedThroughByAthlete([
      { athlete_id: null, week_start_date: '2027-03-07' },
      { athlete_id: T1, week_start_date: null },
      { athlete_id: T1, week_start_date: 'soon' },
    ]);
    expect(m.size).toBe(0);
  });

  it('normalises a non-Sunday week start to its plan week', () => {
    expect(plannedThroughByAthlete([{ athlete_id: T1, week_start_date: '2026-12-15' }]).get(T1)).toBe('2026-12-19');
  });

  it('plannedAhead counts only trainees planned past this week', () => {
    expect(plannedAheadCount([
      { plannedThrough: '2027-01-02' }, { plannedThrough: '2026-12-19' }, { plannedThrough: null }, {},
    ], '2026-12-13')).toBe(1);
  });

  it('the lookback is 26 weeks', () => {
    expect(PLANNED_THROUGH_LOOKBACK_WEEKS).toBe(26);
    expect(plannedThroughSince('2026-12-13')).toBe('2026-06-14');
  });

  it('the flag exists and defaults off', () => {
    expect(FEATURES[PLANNED_THROUGH_FEATURE].defaultEnabled).toBe(false);
  });
});

// ── The route ────────────────────────────────────────────────────────────────

const athlete = (aid: string, extra: Record<string, unknown>) => ({
  id: aid, coach_id: COACH_ID, email: `${aid}@example.test`, status: 'active', approved: true,
  group_id: null, garmin_auth: false, has_garmin: false, has_strava: false, is_academy: false,
  created_at: '2026-01-01T00:00:00Z', academy_coach_id: null, academy_band_id: null, ...extra,
});

const tables: Tables = {
  athletes: [
    athlete(MANAGER, { name: 'Manager', role: 'admin' }),
    athlete(ACADEMY_COACH, { name: 'Academy Coach', role: 'coach', extra_roles: ['academy_coach'] }),
    athlete(CLUB_COACH, { name: 'Club Coach', role: 'coach' }),
    athlete(T1, { name: 'Trainee One', role: 'runner', is_academy: true, academy_coach_id: ACADEMY_COACH }),
    athlete(T2, { name: 'Trainee Two', role: 'runner', is_academy: true }),
    athlete(RUNNER, { name: 'Runner', role: 'runner' }),
  ],
  weekly_plans: [
    { id: 'p1', coach_id: COACH_ID, athlete_id: T1, week_start_date: '2026-12-13' },
    { id: 'p2', coach_id: COACH_ID, athlete_id: T1, week_start_date: '2026-12-27' },
    { id: 'p3', coach_id: COACH_ID, athlete_id: T2, week_start_date: '2026-11-01' },
    { id: 'p4', coach_id: COACH_ID, athlete_id: RUNNER, week_start_date: '2027-02-07' },
    { id: 'p5', coach_id: COACH_ID, athlete_id: null, week_start_date: '2027-02-07' },
  ],
};
const db = fakeDb(tables);

type User = { athleteId: string; role: string; roles: string[]; isStaff: boolean };
let user: User;
let flagOn = true;
const flagCalls: Array<[string, string]> = [];

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => db,
  createServerClientWithAuth: async () => db,
}));
vi.mock('@/lib/features/server', async (orig) => ({
  ...(await orig<typeof import('@/lib/features/server')>()),
  isFeatureEnabled: async (feature: string, athleteId: string) => { flagCalls.push([feature, athleteId]); return flagOn; },
}));
vi.mock('@/lib/auth-session', async (orig) => {
  const real = await orig<typeof import('@/lib/auth-session')>();
  return {
    ...real,
    requireSession: async () => ({
      ok: true as const,
      user: {
        email: `${user.athleteId}@example.test`, athleteEmail: `${user.athleteId}@example.test`, athleteId: user.athleteId,
        name: 'Caller', role: user.role, roles: user.roles, groupId: null, athleteStatus: 'active', membership: 'member',
        isStaff: user.isStaff, isSuperUser: false, canApprove: user.isStaff, isCoreRunner: false,
      },
    }),
  };
});

const { GET } = await import('@/app/api/academy/members/route');
const get = async (query = '') => {
  const res = await GET(new Request(`http://localhost/api/academy/members${query}`, { headers: { authorization: 'Bearer test' } }));
  return { status: res.status, body: await res.json() as Record<string, unknown> & { members?: Array<Record<string, unknown>> } };
};
const byId = (body: { members?: Array<Record<string, unknown>> }) => new Map((body.members || []).map((m) => [m.athleteId as string, m]));

const MANAGER_USER: User = { athleteId: MANAGER, role: 'admin', roles: ['admin'], isStaff: true };
const ACADEMY_COACH_USER: User = { athleteId: ACADEMY_COACH, role: 'coach', roles: ['coach', 'academy_coach'], isStaff: true };
const CLUB_COACH_USER: User = { athleteId: CLUB_COACH, role: 'coach', roles: ['coach'], isStaff: true };
const MEMBER_USER: User = { athleteId: RUNNER, role: 'runner', roles: [], isStaff: false };

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterAll(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
beforeEach(() => { flagOn = true; flagCalls.length = 0; });

describe('GET /api/academy/members — plannedThrough', () => {
  it('a manager gets every trainee\'s planned-through and the plannedAhead KPI', async () => {
    user = MANAGER_USER;
    const { status, body } = await get();
    expect(status).toBe(200);
    const m = byId(body);
    expect(m.get(T1)?.plannedThrough).toBe('2027-01-02');
    expect(m.get(T2)?.plannedThrough).toBe('2026-11-07');   // in the past: the native "plan ran out" alert
    expect(m.has(RUNNER)).toBe(false);                      // a club runner's plan never rides this payload
    expect(body.plannedAhead).toBe(1);
    expect(flagCalls).toContainEqual([PLANNED_THROUGH_FEATURE, MANAGER]);
  });

  it('an academy coach gets it for their own trainees only', async () => {
    user = ACADEMY_COACH_USER;
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body.scope).toBe('coach');
    const m = byId(body);
    expect([...m.keys()]).toEqual([T1]);
    expect(m.get(T1)?.plannedThrough).toBe('2027-01-02');
    expect(body.plannedAhead).toBe(1);
  });

  it('a manager narrowed with ?scope=coach gets only their own trainees (none here)', async () => {
    user = MANAGER_USER;
    const { body } = await get('?scope=coach');
    expect(body.members).toEqual([]);
    expect(body).not.toHaveProperty('plannedAhead');
  });

  it('NEGATIVE: a club coach with no academy trainees gets nothing new', async () => {
    user = CLUB_COACH_USER;
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body.members).toEqual([]);
    expect(body).not.toHaveProperty('plannedAhead');
    expect(JSON.stringify(body)).not.toContain('plannedThrough');
  });

  it('NEGATIVE: an academy coach never gets another coach\'s trainee', async () => {
    user = { athleteId: CLUB_COACH, role: 'academy_coach', roles: ['academy_coach'], isStaff: true }; // T1 is paired with ACADEMY_COACH
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body.members).toEqual([]);
    expect(JSON.stringify(body)).not.toContain('plannedThrough');
  });

  it('NEGATIVE: a plain member is refused, as before', async () => {
    user = MEMBER_USER;
    const { status, body } = await get();
    expect(status).toBe(403);
    expect(JSON.stringify(body)).not.toContain('plannedThrough');
  });

  it('flag off: the payload carries neither field (exactly as before)', async () => {
    flagOn = false;
    user = MANAGER_USER;
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body).not.toHaveProperty('plannedAhead');
    for (const m of body.members || []) expect(m).not.toHaveProperty('plannedThrough');
  });
});
