// @isolate
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ID, callAs, routeModule, type GateRow, type RoleName } from './helpers/roleGateMatrix';

/**
 * R11: the status-level server leaks from the 45.4/45.5 static role audit
 * (native ops-plan design/rel-45.4/ROLE-AUDIT.md, S1–S11), as expected failures.
 *
 * Each leak has two tests:
 *  - CURRENT pins what the route answers today, so the harness is known to reach
 *    the handler (a KNOWN GAP that "fails" for a harness reason would prove nothing);
 *  - KNOWN GAP (`it.fails`) asserts the audit's proposed fix. It passes while the
 *    leak is open. When the route is fixed, both flip: delete the CURRENT pin and
 *    turn the `it.fails` into a plain `it`. Same pattern as pendingNativeRoutes.test.ts.
 *
 * No route is changed here: each fix is an exposure decision for the owner.
 *
 * Not here, because the leak is in which FIELDS go out, not in the status, and
 * an empty fake database cannot show a field: S1 (activities/analysis workout
 * targets + similar), S2 (feed `visibility='private'`), S3 (academy/segments for
 * a trainee), S4 (lib/pace-band/extras last runs). S7 (admin/entry-queue emails) is fixed and
 * tested field by field in entryQueueContacts.test.ts. S1 (`similar` only; 22.12) is fixed in
 * activityRunPageRoutesS5.test.ts, S4 (trainee band write + last runs; 22.12) in paceBand*.test.ts.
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

beforeAll(() => {
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }));
});

const as = async (row: GateRow, role: RoleName) => callAs(await routeModule(row[1]), row, role);

// [audit id, row, the role that should be refused, what that role gets today, the audit's proposed fix]
const LEAKS: Array<[string, GateRow, RoleName, number, string]> = [
  ['S5', ['GET', 'academy/test-invitation', 'staff', 200, { query: `athleteId=${ID}` }], 'coach', 200,
    "a club coach reads another athlete's open test invitation; proposed: refuseUnlessTheirTrainee in GET"],
  ['S6', ['GET', 'admin/users', 'admin', 200], 'coach', 200,
    "every member's email, role and approval to any staff; proposed: GET → requireAdminCaller"],
  ['S8', ['GET', 'admin/core-runners', 'admin', 200], 'coach', 200,
    "every athlete's email and role to any staff; proposed: GET → requireAdminCaller (or drop email)"],
  ['S9', ['GET', 'admin/email-health', 'admin', 200], 'coach', 200,
    'email_log recipients to any staff; proposed: require isAdminCaller (or mask `to`)'],
  ['S10', ['GET', 'admin/people', 'admin', 200], 'coach', 200,
    'the admin People list (roles, account and push health) to any staff; proposed: requireAdminCaller'],
  ['S11', ['GET', 'store/orders', 'admin', 200, { query: `athleteId=${ID}` }], 'coach', 200,
    "any member's purchase history to any staff; proposed: athleteId ≠ caller needs super or primary admin"],
];

describe('ROLE-AUDIT server leaks (status level)', () => {
  for (const [id, row, role, today, fix] of LEAKS) {
    const label = `${id} ${row[0]} /api/${row[1]}${row[4]?.query ? `?${row[4].query}` : ''} as ${role}`;
    it(`CURRENT ${label} → ${today}`, async () => {
      expect(await as(row, role)).toBe(today);
      // ...and a runner is refused, so the leak is staff-wide, not public.
      expect(await as(row, 'runner')).toBe(403);
    });
    it.fails(`KNOWN GAP ${label} → 403 (${fix})`, async () => {
      expect(await as(row, role)).toBe(403);
    });
  }
});
