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
import { testAccountIds, visibilityFromIds, type CallerVisibility } from '@/lib/athletes/test-accounts';

type Viewer = { athleteId?: string | null; isStaff?: boolean };

/** The one gate. Pass `testIds` when the route already read them (saves the query). */
export async function callerVisibility(db: SupabaseClient, viewer: Viewer, testIds?: Set<string>): Promise<CallerVisibility> {
  return visibilityFromIds(db, viewer, testIds ?? (await testAccountIds(db)));
}

/** Whether this caller is a (non-staff) test account. One test-id read; no roster read. */
export async function isTestCaller(db: SupabaseClient, viewer: Viewer, testIds?: Set<string>): Promise<boolean> {
  if (viewer.isStaff || !viewer.athleteId) return false;
  return (testIds ?? (await testAccountIds(db))).has(viewer.athleteId);
}
