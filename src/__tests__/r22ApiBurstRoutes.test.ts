// @isolate
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ME, ROLES, assertGate, callAs, routeModule, type GateRow, type RoleName } from './helpers/roleGateMatrix';

/**
 * R22 G4: the 19-20.11 API 500 burst (tickets 181,180,179,178,177,176,175,174,173,172,
 * 171,166,152,150,124,122). Verified from the code, not from prod: every route on the
 * list, called as each role with the real gates and an empty club, answers 200 or its
 * own 401/403/404, never 5xx.
 *
 * Routes already pinned elsewhere are not repeated here: academy/members, academy/dispatch,
 * admin/podium, activities, PUT maintenance, PUT admin/tab-permissions, strava/sync-activities
 * (roleGates*.test.ts); academy/readiness, academy/trainee-setup (their own route tests);
 * activities/details (activityDetailsContract.test.ts).
 *
 * "Academy trainee" is the runner session: the gates decide on roles, and whether an
 * athlete is in the academy is a database row, which this empty fake does not have.
 */

vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<typeof import('@/lib/maintenance')>()), readMaintenance: async () => ({ on: false, allow: [] }) }));
vi.mock('@/lib/auth-session', async (orig) => (await import('./helpers/roleGateMatrix')).authSessionMock(orig as () => Promise<Record<string, unknown>>));
vi.mock('@/lib/supabase/server', async () => (await import('./helpers/roleGateMatrix')).supabaseMock);
vi.mock('next/server', async (orig) => ({
  ...(await orig<typeof import('next/server')>()),
  after: (fn: () => unknown) => { void Promise.resolve().then(fn).catch(() => {}); },
}));
vi.mock('next/cache', async (orig) => ({
  ...(await orig<typeof import('next/cache')>()),
  unstable_cache: <T,>(fn: T) => fn,
  revalidateTag: () => {},
  revalidatePath: () => {},
}));

// Loaded here once: on a busy machine it takes seconds, and they are not to come out of the first test's five.
await import('@/app/api/academy/coach-tools/route');

beforeAll(() => {
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }));
});

// The member, the academy trainee (= runner, see above), the club coach, the academy coach.
const CALLERS: RoleName[] = ['runner', 'core', 'coach', 'academyCoach', 'academyManager', 'admin', 'super'];

describe('staff routes from the burst: role matrix', () => {
  const ROWS: GateRow[] = [
    ['GET', 'academy/coach-tools', 'staff', 200],     // 173
    ['GET', 'academy/readiness', 'staff', 200],       // 174 (list)
  ];
  for (const row of ROWS) {
    it(`${row[0]} /api/${row[1]}`, async () => {
      await assertGate(await routeModule(row[1]), row);
    });
  }
});

describe('member routes from the burst: every role gets 200 for its own data', () => {
  // [route, query, who] — `who` defaults to CALLERS.
  const ROWS: Array<[string, string, string]> = [
    ['notifications/inbox', `athleteId=${ME}`, '179'],
    ['attendance/lineup', 'weekStart=2026-11-15&day=1', '178'],
    ['athletes/summary', `athleteId=${ME}`, '181'],
    ['podium', '', '150'],
    ['maintenance', '', '180'],
    ['admin/tab-permissions', '', '176'],
  ];
  for (const [route, query, ticket] of ROWS) {
    it(`GET /api/${route} (ticket ${ticket})`, async () => {
      const mod = await routeModule(route);
      for (const role of CALLERS) {
        expect(await callAs(mod, ['GET', route, 'staff', 200, { query }], role), `${route} as ${role}`).toBe(200);
      }
    });
  }

  it('GET /api/notifications/inbox and athletes/summary: a member asking for someone else gets 403, staff 200', async () => {
    const other = '44444444-4444-4444-8444-444444444444';
    for (const route of ['notifications/inbox', 'athletes/summary']) {
      const mod = await routeModule(route);
      const row: GateRow = ['GET', route, 'staff', 200, { query: `athleteId=${other}` }];
      expect(await callAs(mod, row, 'runner'), `${route} runner`).toBe(403);
      for (const role of ['coach', 'academyCoach', 'admin'] as RoleName[]) {
        expect(await callAs(mod, row, role), `${route} ${role}`).toBe(200);
      }
    }
  });

  it('GET /api/maintenance answers 200 even with no session (it never gates)', async () => {
    expect(await callAs(await routeModule('maintenance'), ['GET', 'maintenance', 'staff', 200], null)).toBe(200);
  });
});

describe('POST /api/auth/silent-session (ticket 177)', () => {
  it('no device cookie is a 401, not a 500', async () => {
    const { NextRequest } = await import('next/server');
    const { POST } = await import('@/app/api/auth/silent-session/route');
    const res = await POST(new NextRequest('https://madregot.test/api/auth/silent-session', {
      method: 'POST', headers: { origin: 'https://madregot.test', 'content-type': 'application/json' }, body: '{}',
    }));
    expect(res.status).toBe(401);
  });
});

describe('PUT /api/admin/tab-permissions (ticket 176)', () => {
  it('a body that is not JSON is a 400 for the admin, not a 500', async () => {
    const { PUT } = await import('@/app/api/admin/tab-permissions/route');
    const { state } = await import('./helpers/roleGateMatrix');
    state.user = ROLES.admin;
    const res = await PUT(new Request('https://madregot.test/api/admin/tab-permissions', {
      method: 'PUT', headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: 'not json',
    }));
    expect(res.status).toBe(400);
  });
});

it('the role table above uses the shared sessions', () => {
  expect(Object.keys(ROLES)).toEqual(expect.arrayContaining(CALLERS));
});
