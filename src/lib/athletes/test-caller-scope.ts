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
import { NO_YOUTH, withYouthWorld, youthAthleteIds, type YouthRead } from '@/lib/youth/world';

type Viewer = { athleteId?: string | null; isStaff?: boolean };

/**
 * The one gate. Pass `testIds` when the route already read them, or is reading them (saves the query), and
 * the same for `pendingIds`. Neither set is changed here.
 *
 * Also hides unapproved runners (#77, 02.12): their runs, posts, likes, comments and name reach
 * only themselves and staff, on every surface that already asks this gate. A test caller's
 * allow list already excludes them. Fails open with `pendingAthleteIds` (read error → none).
 *
 * And the U21 youth closed world (migration 414, lib/youth/world.ts): an adult never sees a
 * youth athlete, a youth caller sees only self + staff (F4). Data-based (flags off too); with no
 * youth rows the extra read is empty and nothing changes. Fails closed for youth.
 */
export async function callerVisibility(db: SupabaseClient, viewer: Viewer, testIds?: Set<string> | Promise<Set<string>>, pendingIds?: Promise<Set<string>>): Promise<CallerVisibility> {
  // All three reads go out before any is awaited: an `await` inside the array held the pending
  // and youth reads back until the test ids were in (one round trip per call, EFFICIENCY Q7 1b).
  const idsRead = testIds ? Promise.resolve(testIds) : testAccountIds(db);
  const pendingRead = viewer.isStaff ? Promise.resolve(new Set<string>()) : pendingIds ?? pendingAthleteIds(db);
  const youthRead = viewer.isStaff ? Promise.resolve(NO_YOUTH) : youthAthleteIds(db);
  const [vis, pending, youth] = await Promise.all([
    idsRead.then((ids) => visibilityFromIds(db, viewer, ids)),
    pendingRead,
    youthRead,
  ]);
  return withYouthWorld(db, withPendingHidden(vis, pending, viewer), viewer, youth);
}

/** `vis` with the pending runners other than the viewer added to `hidden`. Pure; exported for tests. */
export function withPendingHidden(vis: CallerVisibility, pending: Set<string>, viewer: Viewer): CallerVisibility {
  if (viewer.isStaff || vis.scope) return vis;
  const others = [...pending].filter((id) => id !== viewer.athleteId);
  if (others.length === 0) return vis;
  const hidden = hiddenPlus(vis.hidden, others);
  return { scope: null, hidden, sees: (id) => !id || !hidden.has(id) };
}

/**
 * Whether this caller lives in a closed world: a (non-staff) test account, or a U21 youth athlete
 * (migration 414). Every club-wide list that answers "empty" for a test caller (leaderboard,
 * pinned posts, celebrations, birthdays, photo folders) answers empty for a youth caller too —
 * those lists are of adults. One test-id read + one youth read; no roster read. Fails closed on
 * a failed youth read.
 */
export async function isTestCaller(db: SupabaseClient, viewer: Viewer, testIds?: Set<string>, youth?: YouthRead): Promise<boolean> {
  if (viewer.isStaff || !viewer.athleteId) return false;
  const [ids, y] = await Promise.all([testIds ?? testAccountIds(db), youth ?? youthAthleteIds(db)]);
  return ids.has(viewer.athleteId) || y.failed || y.ids.has(viewer.athleteId);
}

/**
 * Whether this caller is a (non-staff) TEST ACCOUNT — the App Review account. Unlike
 * `isTestCaller` it does NOT count youth members, so a route can close a list to the reviewer
 * without emptying it for a real U21 member. One test-id read (none when `testIds` is passed).
 * members/search uses it, and narrows youth by `callerVisibility`, as the members list does.
 */
export async function isTestAccountCaller(db: SupabaseClient, viewer: Viewer, testIds?: Set<string>): Promise<boolean> {
  if (viewer.isStaff || !viewer.athleteId) return false;
  return (testIds ?? (await testAccountIds(db))).has(viewer.athleteId);
}
