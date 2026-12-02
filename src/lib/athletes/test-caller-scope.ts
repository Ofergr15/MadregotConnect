/**
 * App Review (01.12): what a test-account CALLER may see of other athletes — itself and the members
 * of its demo group(s), never a real member. The logic lives in lib/athletes/test-accounts.ts
 * (visibilityFromIds); this module only reads the test ids through that module's export, so a test
 * that mocks `testAccountIds` drives these gates too.
 *
 * For a real member or staff nothing changes: `scope` is null and `hidden` is exactly
 * hiddenTestAccountsFor — one test-id read, which every route already made.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { hiddenPlus, testAccountIds, visibilityFromIds, type CallerVisibility } from '@/lib/athletes/test-accounts';
import { pendingAthleteIds } from '@/lib/auth/pending-athletes';

type Viewer = { athleteId?: string | null; isStaff?: boolean };

/**
 * The one gate. Pass `testIds` when the route already read them (saves the query).
 *
 * Also hides unapproved runners (#77, 02.12): their runs, posts, likes, comments and name reach
 * only themselves and staff, on every surface that already asks this gate. A test caller's
 * allow list already excludes them. Fails open with `pendingAthleteIds` (read error → none).
 */
export async function callerVisibility(db: SupabaseClient, viewer: Viewer, testIds?: Set<string>): Promise<CallerVisibility> {
  const [vis, pending] = await Promise.all([
    visibilityFromIds(db, viewer, testIds ?? (await testAccountIds(db))),
    viewer.isStaff ? Promise.resolve(new Set<string>()) : pendingAthleteIds(db),
  ]);
  return withPendingHidden(vis, pending, viewer);
}

/** `vis` with the pending runners other than the viewer added to `hidden`. Pure; exported for tests. */
export function withPendingHidden(vis: CallerVisibility, pending: Set<string>, viewer: Viewer): CallerVisibility {
  if (viewer.isStaff || vis.scope) return vis;
  const others = [...pending].filter((id) => id !== viewer.athleteId);
  if (others.length === 0) return vis;
  const hidden = hiddenPlus(vis.hidden, others);
  return { scope: null, hidden, sees: (id) => !id || !hidden.has(id) };
}

/** Whether this caller is a (non-staff) test account. One test-id read; no roster read. */
export async function isTestCaller(db: SupabaseClient, viewer: Viewer, testIds?: Set<string>): Promise<boolean> {
  if (viewer.isStaff || !viewer.athleteId) return false;
  return (testIds ?? (await testAccountIds(db))).has(viewer.athleteId);
}
