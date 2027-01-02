// @isolate
import { beforeAll, describe, it, vi } from 'vitest';
import { ID, assertGate, routeModule, type GateRow } from './helpers/roleGateMatrix';

/**
 * R11 role matrix: /api/admin/**.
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
 *
 * Not here: admin/leads and admin/leads/touch open by a list of people, not by role (inquiriesAccess.test.ts).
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

// Loaded here once: on a busy machine it takes seconds, and they are not to come out of the first test's five.
await import('@/app/api/admin/approve/route');
await import('@/app/api/admin/club-week/cleanup/route');

// No request leaves the process: mail, push, Garmin and Strava all answer an empty 200.
beforeAll(() => {
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }));
});

const ROWS: GateRow[] = [
  ['POST', 'admin/approve', 'approver', 404, { body: { athleteId: ID } }],
  ['GET', 'admin/athlete-source', 'staff', 200],
  ['POST', 'admin/badges/icon', 'staff', 'any'],
  ['GET', 'admin/birthdays', 'admin', 200],
  ['PUT', 'admin/birthdays', 'admin', 409],
  ['POST', 'admin/birthdays/photo', 'admin', 409],
  ['GET', 'admin/celebrations', 'staffOrApprover', 200],
  ['PATCH', 'admin/celebrations', 'staffOrApprover', 400],
  ['GET', 'admin/champions', 'staffOrApprover', 200],
  ['POST', 'admin/champions', 'staffOrApprover', 400],
  ['PATCH', 'admin/champions', 'staffOrApprover', 400],
  ['DELETE', 'admin/champions', 'staffOrApprover', 400],
  ['POST', 'admin/cheers', 'approver', 400],
  ['GET', 'admin/client-diagnostics', 'staff', 200],
  ['GET', 'admin/club-numbers', 'admin', 200],
  ['POST', 'admin/club-stories', 'staffOrApprover', 400],
  ['DELETE', 'admin/club-stories', 'staffOrApprover', 400],
  ['POST', 'admin/club-week/cleanup', 'admin', 400],
  ['GET', 'admin/content/drafts', 'approver', 200],
  ['POST', 'admin/content/drafts', 'approver', 400],
  ['GET', 'admin/content/surveys', 'staff', 200],
  ['GET', 'admin/content/surveys/[id]', 'staff', 404],
  ['POST', 'admin/content/surveys/[id]', 'admin', 404],
  ['GET', 'admin/core-runners', 'staff', 200],
  ['PUT', 'admin/core-runners', 'admin', 400],
  ['GET', 'admin/data-check', 'staff', 400],
  ['GET', 'admin/entry-queue', 'staff', 200],
  ['POST', 'admin/entry-queue/nudge', 'super', 400],
  ['GET', 'admin/errors', 'admin', 200],
  ['GET', 'admin/finance', 'admin', 200],
  ['POST', 'admin/finance/remind', 'admin', 400],
  ['GET', 'admin/finance/unpaid', 'admin', 200],
  ['GET', 'admin/garmin-health', 'staff', 200],
  ['GET', 'admin/group-change-requests', 'staff', 200],
  ['POST', 'admin/group-change-requests', 'staff', 400],
  ['GET', 'admin/join-requests', 'approver', 200],
  ['POST', 'admin/join-requests/[id]/decision', 'approver', 400],
  ['GET', 'admin/joiners/in-progress', 'super', 404],
  ['POST', 'admin/joiners/remind', 'super', 404],
  ['GET', 'admin/manager-home', 'manager', 200],
  ['GET', 'admin/mobile-tab-permissions', 'staff', 200],
  ['PUT', 'admin/mobile-tab-permissions', 'admin', 400],
  ['GET', 'admin/club-management', 'admin', 404], // behind native_mgmt_club_management
  ['GET', 'admin/club-management/people', 'admin', 404],
  ['GET', 'admin/move', 'super', 200],
  ['POST', 'admin/move', 'super', 400],
  ['POST', 'admin/hero-photo', 'admin', 'any'],
  ['DELETE', 'admin/hero-photo', 'admin', 200],
  ['GET', 'admin/native-min-version', 'admin', 200],
  ['PUT', 'admin/native-min-version', 'admin', 200],
  ['GET', 'admin/needs-you', 'staff', 200],
  ['GET', 'admin/not-run', 'staff', 200],
  ['POST', 'admin/not-run/message', 'staff', 400],
  ['GET', 'admin/notifications', 'admin', 200],
  ['PUT', 'admin/notifications', 'admin', 400],
  ['POST', 'admin/notifications/image', 'approver', 'any'],
  ['GET', 'admin/onboarding-funnel', 'approver', 200],
  ['GET', 'admin/overview', 'staff', 200],
  // Role sweep M8: admin or club coach (iOS CoachPacksModel.swift:20, A / C); an academy manager for academy people (RR-23); an academy coach 403.
  ['POST', 'admin/pack-move', 'packMove', 400],
  ['GET', 'admin/people', 'staff', 200],
  ['GET', 'admin/perks', 'staff', 200],
  ['POST', 'admin/perks', 'staff', 400],
  ['POST', 'admin/perks/image', 'staff', 'any'],
  ['GET', 'admin/photos-status', 'staff', 404],
  ['GET', 'admin/podium', 'staff', 200],
  ['POST', 'admin/podium', 'staff', 400],
  ['PUT', 'admin/pro/week', 'staff', 404],
  ['POST', 'admin/publish/message', 'approver', 400],
  ['GET', 'admin/push-health', 'admin', 200],
  ['POST', 'admin/race-live/pull', 'staff', 404],
  ['GET', 'admin/registrations', 'approver', 200],
  ['POST', 'admin/registrations/approve', 'approver', 400],
  ['POST', 'admin/registrations/resend', 'approver', 400],
  // Approves requests AND manages the academy: of these roles only the super user is both.
  ['GET', 'admin/registrations/to-academy', 'super', 'any'],
  ['POST', 'admin/registrations/to-academy', 'super', 400],
  ['GET', 'admin/scheduled-composer', 'staff', 200],
  ['POST', 'admin/scheduled-composer', 'admin', 400],
  ['PATCH', 'admin/scheduled-composer/[id]', 'admin', 404],
  ['DELETE', 'admin/scheduled-composer/[id]', 'admin', 404],
  ['POST', 'admin/scheduled-composer/preview', 'admin', 400],
  ['GET', 'admin/season/next', 'staff', 404],
  ['PUT', 'admin/season/next', 'staff', 404],
  ['POST', 'admin/season/next/open', 'staff', 404],
  ['GET', 'admin/signup-queue', 'approver', 200],
  ['POST', 'admin/signup-queue', 'approver', 400],
  ['GET', 'admin/status', 'staff', 200],
  ['GET', 'admin/store/orders', 'admin', 200],
  ['PATCH', 'admin/store/orders/[id]', 'admin', 400],
  ['GET', 'admin/store/orders/[id]/email-preview', 'admin', 404],
  ['GET', 'admin/store/orders/[id]/history', 'admin', 200],
  ['POST', 'admin/store/products/image', 'staff', 'any'],
  ['GET', 'admin/stories/person', 'admin', 400],
  ['PATCH', 'admin/stories/person', 'admin', 400],
  ['DELETE', 'admin/stories/person', 'admin', 400],
  ['GET', 'admin/strava/webhook-subscribe', 'admin', 'any'],
  ['POST', 'admin/strava/webhook-subscribe', 'admin', 'any'],
  ['DELETE', 'admin/strava/webhook-subscribe', 'admin', 'any'],
  ['GET', 'admin/surveys', 'approver', 200],
  ['POST', 'admin/surveys', 'admin', 400],
  ['PUT', 'admin/tab-permissions', 'admin', 400],
  ['GET', 'admin/trainee-data-coverage', 'admin', 200],
  ['GET', 'admin/users', 'staff', 200],
  ['PUT', 'admin/users', 'admin', 400],
  ['DELETE', 'admin/users', 'admin', 400],
  ['GET', 'admin/week-summary-default', 'staff', 404],
  ['PUT', 'admin/week-summary-default', 'staff', 404],
];

describe('Admin role gates', () => {
  it.each(ROWS)('%s /api/%s → %s only', async (...row) => {
    const r = row as GateRow;
    await assertGate(await routeModule(r[1]), r);
  });
});
