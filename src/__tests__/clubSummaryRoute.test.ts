import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * GET /api/club/summary (Club v2, Q-210) end to end: the real session gate, caller
 * resolution and summary over a fake database. The numbers themselves are pinned in
 * clubSummary.test.ts and clubSummaryEdges.test.ts; here it is who gets an answer
 * and what the route says when there is nothing to show.
 */

type Read = { table: string; filters: Array<[string, unknown]> };
let reads: Read[] = [];
let sessionRows: unknown[] = [];
let tables: Record<string, unknown[]> = {};
let failing: string | null = null;

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { email: 'me@example.com' } }, error: null }) },
  }),
}));

vi.mock('@/lib/supabase/server', () => {
  const chainFor = (read: Read): unknown => new Proxy({}, {
    get(_t, prop) {
      if (typeof prop === 'symbol') return undefined;
      if (prop === 'then') {
        // The session looks its own row up by email; the summary reads the roster.
        const isSession = read.filters.some(([column]) => column === 'email');
        const answer = !isSession && read.table === failing
          ? { data: null, error: { message: 'secret database detail' } }
          : { data: read.table === 'athletes' && isSession ? sessionRows : tables[read.table] ?? [], error: null };
        return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
          Promise.resolve(answer).then(resolve, reject);
      }
      return (...args: unknown[]) => {
        if (prop === 'eq' || prop === 'in') read.filters.push([args[0] as string, args[1]]);
        return chainFor(read);
      };
    },
  });
  return {
    createServerClient: () => ({
      from(table: string) {
        const read: Read = { table, filters: [] };
        reads.push(read);
        return chainFor(read);
      },
    }),
  };
});

const { clearSessionCache } = await import('@/lib/auth-session');
const { clearMaintenanceCache } = await import('@/lib/maintenance');
const { ENABLEMENTS_TABLE } = await import('@/lib/features/server');
const { GET } = await import('@/app/api/club/summary/route');

// Thursday 2026-12-17, 10:00 Israel. Plan week = Sun 12-13, activity week = Mon 12-14.
const NOW = new Date('2026-12-17T08:00:00Z');
const P1 = 'pack-1';

const athlete = (id: string, over: Record<string, unknown> = {}) => ({
  id, name: `name-${id}`, avatar_url: null, role: 'runner', group_id: P1, status: 'active', approved: true,
  created_at: '2025-01-01T00:00:00Z', ...over,
});
const RUNNER = athlete('me');
const COACH = athlete('me', { role: 'coach' });

function clubWithData() {
  tables = {
    athletes: [athlete('me'), athlete('mate')],
    groups: [{ id: P1, name: 'Group 1' }],
    pain_reports: [{ id: 'p1', athlete_id: 'mate', area: 'knee', created_at: '2026-12-16T10:00:00Z', status: 'open' }],
    pack_attendance: [{ pack_id: P1, session_date: '2026-12-15', athlete_id: 'mate', status: 'absent' }],
  };
}

function get(signedIn = true) {
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(NOW.getTime() / 1000) + 3600 })).toString('base64url');
  return GET(new Request('https://madregot.app/api/club/summary', {
    headers: signedIn ? { authorization: `Bearer h.${payload}.sig` } : {},
  }));
}

/** Tables only the summary reads: none of them may be touched for a refused caller. */
const CLUB_TABLES = ['groups', 'weekly_plans', 'athlete_activities', 'pain_reports', 'pack_attendance'];
const clubReads = () => reads.filter((r) => CLUB_TABLES.includes(r.table)
  || (r.table === 'athletes' && r.filters.some(([column]) => column === 'coach_id')));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://project.supabase.co');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon');
  clearSessionCache();
  clearMaintenanceCache();
  reads = [];
  failing = null;
  sessionRows = [RUNNER];
  clubWithData();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('GET /api/club/summary: empty club', () => {
  beforeEach(() => { tables = {}; });

  it.each([
    ['a runner', RUNNER, false, null],
    ['a coach', COACH, true, []],
  ])('answers %s 200 with a complete, empty payload', async (_who, row, viewerIsStaff, reporters) => {
    sessionRows = [row];
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      planWeek: '2026-12-13',
      activityWeek: '2026-12-14',
      viewerIsStaff,
      packs: [],
      adherence: {
        weeks: ['2026-10-18', '2026-10-25', '2026-11-01', '2026-11-08', '2026-11-15', '2026-11-22', '2026-11-29', '2026-12-06', '2026-12-13'],
        club: Array(9).fill(null),
        byPack: [],
      },
      km: { weeks: ['2026-12-07', '2026-12-14'], club: { current: 0, previous: 0 }, byPack: [], academy: { current: 0, previous: 0, members: 0, active: 0 } },
      mine: null,
      attendance: { sessions: [] },
      painReports: { total: 0, byPack: [], byArea: [], history: Array(9).fill(0), recurring: 0, reporters },
      members: { total: 0, active: 0, new: 0, byPack: [] },
    });
  });

  it('is not how a failed roster read looks: that is a 500 with no database detail', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    failing = 'athletes';
    const res = await get();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'failed', code: 'internal' });
  });
});

describe('GET /api/club/summary: member not in the club', () => {
  it('refuses a request with no session, before any read', async () => {
    const res = await get(false);
    expect(res.status).toBe(401);
    expect(reads).toEqual([]);
  });

  it.each([
    ['a signed-in account with no membership', [], 'forbidden'],
    ['a member still waiting for approval', [athlete('me', { approved: false })], 'pending'],
    ['a member who left the club', [athlete('me', { status: 'inactive' })], 'inactive'],
  ])('refuses %s, and reads no club data', async (_who, rows, code) => {
    sessionRows = rows;
    const res = await get();
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.code).toBe(code);
    expect(Object.keys(body).sort()).toEqual(['code', 'error']);
    expect(clubReads()).toEqual([]);
  });

  it('still answers a club member who is in no pack', async () => {
    sessionRows = [athlete('me', { group_id: null })];
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.json()).members.total).toBe(2);
  });
});

describe('GET /api/club/summary: names by role', () => {
  it('gives a runner the counts and no teammate name or id', async () => {
    const body = await (await get()).json();
    expect(body.viewerIsStaff).toBe(false);
    expect(body.painReports).toMatchObject({ total: 1, reporters: null });
    expect(body.attendance.sessions[0].byPack[0]).toEqual({ packId: P1, present: 0, marked: 1, missed: null });
    expect(JSON.stringify(body)).not.toContain('mate');
  });

  it.each([
    ['a coach', COACH],
    ['a super user whose role is runner', athlete('me', { is_super_user: true })],
  ])('gives %s the names', async (_who, row) => {
    sessionRows = [row];
    const body = await (await get()).json();
    expect(body.viewerIsStaff).toBe(true);
    expect(body.painReports.reporters).toMatchObject([{ athleteId: 'mate', name: 'name-mate' }]);
    expect(body.attendance.sessions[0].byPack[0].missed).toEqual([{ athleteId: 'mate', name: 'name-mate' }]);
  });
});

/**
 * Any flag on the Club v2 screen is the client's, and the route never asks for one. What it
 * does ask is how the numbers are counted: the club's switches named here, each off by
 * default. Off, said or not, the answer does not change. A new one is added here on purpose.
 */
describe('GET /api/club/summary: flag off', () => {
  const COUNTING = ['club_runs_once', 'pack_count_one_rule'];
  it('answers the same with every club flag switched off, and asks only how to count', async () => {
    const before = await (await get()).json();
    tables[ENABLEMENTS_TABLE] =['native_club_updates', 'native_club_today', 'native_club_leaderboards', ...COUNTING]
      .map((feature) => ({ feature, scope_type: 'club', scope_id: '*', enabled: false }));
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(before);
    const asked = reads.filter((r) => r.table === ENABLEMENTS_TABLE)
      .flatMap((r) => r.filters.filter(([column]) => column === 'feature').flatMap(([, v]) => v as string[]));
    expect([...new Set(asked)].sort()).toEqual(COUNTING);
  });
});
