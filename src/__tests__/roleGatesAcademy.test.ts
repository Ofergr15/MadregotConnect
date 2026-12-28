// @isolate
import { beforeAll, describe, it, vi } from 'vitest';
import { ID, assertGate, routeModule, type GateRow } from './helpers/roleGateMatrix';

/**
 * R11 role matrix: /api/academy/**, /api/youth/** and /api/u21/**.
 *
 * Every staff / manager / admin / approver handler on these routes that was added
 * or changed since 2026-11-21, one row per HTTP method. A row asserts that no
 * session gets 401, that every role outside the allowed set (runner, core runner,
 * approver, and the staff roles the set leaves out) gets 403 with no database
 * write, and that the allowed roles get through to the handler. Harness and role
 * sets: helpers/roleGateMatrix.ts. The real gates run; only the session and an
 * empty database are faked.
 *
 * A route made wider (a runner let in) or narrower (its staff locked out) fails
 * its row. If that was the decision, change the row in the same PR.
 */

vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<typeof import('@/lib/maintenance')>()), readMaintenance: async () => ({ on: false, allow: [] }) }));
vi.mock('@/lib/auth-session', async (orig) => (await import('./helpers/roleGateMatrix')).authSessionMock(orig as () => Promise<Record<string, unknown>>));
vi.mock('@/lib/supabase/server', async () => (await import('./helpers/roleGateMatrix')).supabaseMock);
// after() needs a request scope; run its callback on the next tick instead.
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

// No request leaves the process: mail, push, Garmin and Strava all answer an empty 200.
beforeAll(() => {
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }));
});

const ROWS: GateRow[] = [
  ['GET', 'academy/adherence', 'staff', 200],
  ['PATCH', 'academy/bands', 'manager', 400],
  // Validates the body before the session, so these rows send a well-formed one. The academy
  // roles are refused by refuseOutOfScope: an empty club has no result inside their trainees.
  // Past the gate the empty club has no such result: 400 'changed' (nothing there to approve).
  ['PATCH', 'academy/benchmarks', 'club', 400, { body: { id: ID, action: 'approve' } }],
  ['DELETE', 'academy/benchmarks', 'club', 200, { query: `id=${ID}` }],
  ['GET', 'academy/candidates', 'manager', 200],
  ['POST', 'academy/candidates', 'manager', 400],
  ['PATCH', 'academy/candidates', 'manager', 400],
  ['PUT', 'academy/coach', 'manager', 400],
  ['GET', 'academy/coach-dashboard', 'staff', 200],
  ['POST', 'academy/completion/request', 'staff', 200],
  ['GET', 'academy/dispatch', 'staff', 400],
  ['POST', 'academy/feedback', 'staff', 400],
  ['GET', 'academy/home', 'staff', 200],
  ['GET', 'academy/hub', 'staff', 200],
  ['GET', 'academy/library/import', 'manager', 200],
  ['POST', 'academy/library/import', 'manager', 400],
  ['GET', 'academy/members', 'staff', 200],
  ['GET', 'academy/payments', 'admin', 200],
  ['POST', 'academy/payments', 'admin', 400],
  ['GET', 'academy/plan-inputs', 'staff', 200],
  ['GET', 'academy/queue', 'staff', 200],
  ['GET', 'academy/report-preview', 'manager', 200],
  ['GET', 'academy/settings', 'staff', 200],
  ['PUT', 'academy/settings', 'manager', 200],
  ['GET', 'academy/stats', 'staff', 200],
  ['GET', 'academy/tests', 'staff', 200],
  ['PATCH', 'academy/tests', 'staff', 400],
  ['GET', 'academy/threads/inbox', 'staff', 200],
  ['GET', 'academy/threads/unhandled', 'staff', 404],
  // Row 99: closing a question follows the list itself; the trainee is checked inside (askCoachClose.test.ts).
  ['POST', 'academy/threads/unhandled/close', 'staff', 404],
  ['GET', 'academy/threads/unhandled/settings', 'staff', 404],
  // Role sweep M7: the write is the academy manager's (iOS AMScreens.swift:561); GET stays staff.
  ['PUT', 'academy/threads/unhandled/settings', 'manager', 404],
  ['GET', 'academy/trends', 'staff', 200],
  ['GET', 'academy/week-moments', 'staff', 200],
  ['PUT', 'academy/week-moments', 'staff', 404],
  ['GET', 'academy/week-moments/board', 'manager', 200],
  ['POST', 'academy/week-moments/send', 'staff', 404],
  ['DELETE', 'academy/week-moments/send', 'staff', 404],
  ['GET', 'academy/weekly-report/preview', 'staff', 200],
  ['GET', 'academy/workouts', 'staff', 200],
  ['POST', 'academy/workouts', 'staff', 400],
  ['DELETE', 'academy/workouts', 'staff', 400],
];

describe('Academy role gates', () => {
  it.each(ROWS)('%s /api/%s → %s only', async (...row) => {
    const r = row as GateRow;
    await assertGate(await routeModule(r[1]), r);
  });
});
