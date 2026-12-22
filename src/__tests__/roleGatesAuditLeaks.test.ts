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
 * tested field by field in entryQueueContacts.test.ts. S1 is fixed in analysisTeammateVerdict.test.ts and
 * activityRunPageRoutesS5.test.ts. S3, S4 and S5 are fixed and tested in roleAuditTraineeReads.test.ts,
 * paceBand*.test.ts and academyTestInvitationRoute.test.ts (an empty fake DB has no trainee to
 * refuse, so S5 answers 404 here, not 403).
 *
 * Fixed and moved out: S6 (admin/users). The roster stays staff-wide on purpose (Coach Tools
 * opens it) and the fix is field-level, email for admins only: adminUsersEmailAdminOnly.test.ts.
 *
 * Fixed and moved out: S8 (admin/core-runners), field-level, email for admins only; the list stays staff-wide (Coach Tools opens הגרעין): coreRunnersEmailAdminOnly.test.ts.
 *
 * Fixed and moved out: S9 (admin/email-health), field-level, recipients for admins only; the route stays staff-wide (entry-queue banner, native ops row): emailHealthRecipientsAdminOnly.test.ts.
 *
 * Fixed and moved out: S10 (admin/people), field-level, the support detail for admins only; the list stays staff-wide (coach space, People wall, native management): peopleSupportDetailAdminOnly.test.ts.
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
const LEAKS: Array<[string, GateRow, RoleName, number, string]> = [];

// Fixed leaks: the KNOWN GAP turned into a plain test, the CURRENT pin dropped.
const FIXED: Array<[string, GateRow, RoleName]> = [
  // S11: another member's purchase history needs super or a primary admin (store/orders GET).
  ['S11', ['GET', 'store/orders', 'admin', 200, { query: `athleteId=${ID}` }], 'coach'],
];

describe('ROLE-AUDIT server leaks (status level)', () => {
  // Empty since 22.12: S5, S6, S8, S9, S10 and S11 are all fixed.
  it('no leak is listed both as open and as fixed', () => {
    const fixed = new Set(FIXED.map(([id]) => id));
    expect(LEAKS.filter(([id]) => fixed.has(id))).toEqual([]);
  });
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

describe('ROLE-AUDIT server leaks, fixed (status level)', () => {
  for (const [id, row, role] of FIXED) {
    const label = `${id} ${row[0]} /api/${row[1]}${row[4]?.query ? `?${row[4].query}` : ''}`;
    it(`${label}: ${role} and runner → 403`, async () => {
      expect(await as(row, role)).toBe(403);
      expect(await as(row, 'runner')).toBe(403);
    });
  }
});
