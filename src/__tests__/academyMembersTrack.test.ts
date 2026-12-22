import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb, type Tables } from './perf-budget/fake-db';
import { COACH_ID } from '@/lib/constants';
import { MEMBERS_TRACK_FEATURE, trackCounts, tracksById } from '@/lib/academy/members-track';
import { FEATURES } from '@/lib/features/flags';

/**
 * פרונטלית · אונליין on GET /api/academy/members (native screen 7, MgmtModule.onlineTrack).
 * Pure rule first, then the route against the in-memory db the response-size budget uses:
 * the track reaches only callers who already receive that member, and only with the flag.
 */

const NOW = new Date('2026-12-16T10:00:00Z');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const MANAGER = id(1);
const ACADEMY_COACH = id(2);
const CLUB_COACH = id(3);
const T1 = id(10);   // academy trainee of ACADEMY_COACH, online
const T2 = id(11);   // academy trainee without a coach, track never set (NULL = frontal)
const RUNNER = id(20); // club runner, not academy

describe('tracksById / trackCounts (pure)', () => {
  it('NULL and unknown values read as frontal', () => {
    const m = tracksById([
      { id: T1, academy_track: 'online' }, { id: T2, academy_track: null }, { id: RUNNER, academy_track: 'hybrid' }, { id: null, academy_track: 'online' },
    ]);
    expect(m.get(T1)).toBe('online');
    expect(m.get(T2)).toBe('frontal');
    expect(m.get(RUNNER)).toBe('frontal');
    expect(m.size).toBe(3);
  });

  it('counts the pills over the members sent; a member without a track is not counted', () => {
    expect(trackCounts([{ academyTrack: 'online' }, { academyTrack: 'frontal' }, { academyTrack: 'frontal' }, {}]))
      .toEqual({ frontal: 2, online: 1 });
  });

  it('the flag exists and defaults off', () => {
    expect(FEATURES[MEMBERS_TRACK_FEATURE].defaultEnabled).toBe(false);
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
    athlete(T1, { name: 'Trainee One', role: 'runner', is_academy: true, academy_coach_id: ACADEMY_COACH, academy_track: 'online' }),
    athlete(T2, { name: 'Trainee Two', role: 'runner', is_academy: true, academy_track: null }),
    athlete(RUNNER, { name: 'Runner', role: 'runner', academy_track: 'online' }),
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

describe('GET /api/academy/members — academyTrack', () => {
  it('a manager gets every trainee\'s track and the pill counts', async () => {
    user = MANAGER_USER;
    const { status, body } = await get();
    expect(status).toBe(200);
    const m = byId(body);
    expect(m.get(T1)?.academyTrack).toBe('online');
    expect(m.get(T2)?.academyTrack).toBe('frontal');
    expect(m.has(RUNNER)).toBe(false);                      // a club runner's row never rides this payload
    expect(body.tracks).toEqual({ frontal: 1, online: 1 });
    expect(flagCalls).toContainEqual([MEMBERS_TRACK_FEATURE, MANAGER]);
  });

  it('an academy coach gets it for their own trainees only', async () => {
    user = ACADEMY_COACH_USER;
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body.scope).toBe('coach');
    const m = byId(body);
    expect([...m.keys()]).toEqual([T1]);
    expect(m.get(T1)?.academyTrack).toBe('online');
    expect(body.tracks).toEqual({ frontal: 0, online: 1 });
  });

  it('NEGATIVE: an academy coach never gets another coach\'s trainee', async () => {
    user = { athleteId: CLUB_COACH, role: 'academy_coach', roles: ['academy_coach'], isStaff: true }; // T1 is paired with ACADEMY_COACH
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body.members).toEqual([]);
    expect(JSON.stringify(body)).not.toContain('academyTrack');
  });

  it('NEGATIVE: a club coach with no academy trainees gets nothing new', async () => {
    user = CLUB_COACH_USER;
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body.members).toEqual([]);
    expect(body).not.toHaveProperty('tracks');
    expect(JSON.stringify(body)).not.toContain('academyTrack');
  });

  it('NEGATIVE: a plain member is refused, as before', async () => {
    user = MEMBER_USER;
    const { status, body } = await get();
    expect(status).toBe(403);
    expect(JSON.stringify(body)).not.toContain('academyTrack');
  });

  it('flag off: the payload carries neither field (exactly as before)', async () => {
    flagOn = false;
    user = MANAGER_USER;
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body).not.toHaveProperty('tracks');
    for (const m of body.members || []) expect(m).not.toHaveProperty('academyTrack');
  });
});
