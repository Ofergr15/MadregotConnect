/**
 * Synthetic QA athletes (migration 201, `athletes.is_test_account`).
 *
 * A test account can write runs, likes, comments etc. without becoming visible to
 * — or notifying — other members. Its own content stays visible to itself and to staff.
 *
 * Fails OPEN: a missing column (migration not pasted yet) or any read error returns
 * an empty set, i.e. exactly today's behaviour.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { isPendingAthlete } from '@/lib/auth/pending-athletes';
import { youthHidesTarget } from '@/lib/youth/world';

export async function testAccountIds(db: SupabaseClient, opts: { orThrow?: boolean } = {}): Promise<Set<string>> {
  try {
    const { data, error } = await db.from('athletes').select('id, is_test_account').eq('is_test_account', true);
    if (error) {
      if (!isMissingColumn(error, 'is_test_account')) {
        if (opts.orThrow) throw error;
        console.error('testAccountIds:', error.message);
      }
      return new Set();
    }
    // Re-checked per row: only an explicit `true` hides anyone.
    return new Set(
      ((data || []) as { id: string; is_test_account?: boolean | null }[])
        .filter((r) => r.is_test_account === true)
        .map((r) => r.id),
    );
  } catch (e) {
    if (opts.orThrow) throw e;
    return new Set();
  }
}

export async function isTestAccount(db: SupabaseClient, athleteId: string | null | undefined): Promise<boolean> {
  if (!athleteId) return false;
  return (await testAccountIds(db)).has(athleteId);
}

/**
 * The ids whose content this viewer must not see: every test account minus the
 * viewer themselves; nothing for staff.
 */
export function hiddenTestAccountsFor(
  testIds: Set<string>,
  viewer: { athleteId?: string | null; isStaff?: boolean },
): Set<string> {
  if (viewer.isStaff || testIds.size === 0) return new Set();
  const hidden = new Set(testIds);
  if (viewer.athleteId) hidden.delete(viewer.athleteId);
  return hidden;
}

/**
 * Whether `targetId`'s content reads as "not there" for this caller: a pending
 * runner (#77) or a test account, unless the caller is that athlete or staff — and, for a
 * test-account caller, every athlete outside its demo group (callerVisibility).
 * The single gate the per-athlete read routes use, so the two rules can't drift.
 */
export async function hiddenFromCaller(
  db: SupabaseClient,
  caller: { athleteId?: string | null; isStaff?: boolean },
  targetId: string | null | undefined,
): Promise<boolean> {
  if (!targetId || caller.isStaff || caller.athleteId === targetId) return false;
  const [pending, ids, youthHides] = await Promise.all([isPendingAthlete(db, targetId), testAccountIds(db), youthHidesTarget(db, caller, targetId)]);
  // The U21 youth closed world (migration 414): an adult never reads a youth, a youth only self + staff (F4).
  if (youthHides) return true;
  if (pending || ids.has(targetId)) {
    // A test account is hidden from real members — but not from a fellow demo-group member.
    if (!pending && caller.athleteId && ids.has(caller.athleteId)) return !(await visibilityFromIds(db, caller, ids)).sees(targetId);
    return true;
  }
  // A real target: hidden from a test-account caller (App Review: only self + demo group).
  return !!caller.athleteId && ids.has(caller.athleteId);
}

/**
 * Groups whose every member is a test account — the App Review account's private demo group.
 * Every group list — the /register picker, the join form, a member's group switch — leaves these
 * out, so a real member never sees or picks a group that exists only for a test account.
 * Removed members don't count either way. Fails open: no column, no ids → nothing hidden.
 * `orThrow`, for a caller that numbers the packs to write paces: a failed read throws (no column
 * yet is still nobody), or the demo group would be counted as a pack.
 */
export async function testOnlyGroupIds(db: SupabaseClient, opts: { orThrow?: boolean } = {}): Promise<Set<string>> {
  const testIds = await testAccountIds(db, opts);
  if (testIds.size === 0) return new Set();
  try {
    const { data, error } = await db.from('athletes').select('id, group_id, status').not('group_id', 'is', null);
    if (error) {
      if (opts.orThrow) throw error;
      return new Set();
    }
    const real = new Set<string>();
    const test = new Set<string>();
    for (const r of (data || []) as { id: string; group_id: string | null; status?: string | null }[]) {
      if (!r.group_id || r.status === 'removed') continue;
      (testIds.has(r.id) ? test : real).add(r.group_id);
    }
    for (const g of real) test.delete(g);
    return test;
  } catch (e) {
    if (opts.orThrow) throw e;
    return new Set();
  }
}

// ── The other direction: what a test-account CALLER sees (App Review, 01.12) ──────────────────
//
// A test account (the App Review "Apple Reviewer") must see only itself and the members of the
// demo group(s) — never a real member's name, photo, GPS or birthday. Every member-facing read
// route asks `callerVisibility` (lib/athletes/test-caller-scope.ts) once and filters with it. For a
// real member or staff nothing changes: `scope` is null and `hidden` is exactly
// hiddenTestAccountsFor (no extra query beyond the test-id read the route already made).

export interface TestCallerScope {
  /** The caller + every test account in a test-only (demo) group. */
  athleteIds: Set<string>;
  /** The test-only (demo) groups. */
  groupIds: Set<string>;
}

/**
 * The hidden set for a test caller: `has(id)` is true for every id NOT in the allow list, so it
 * also hides ids the athletes read didn't return (a deleted row, a read that failed). Its contents
 * (iteration, spread, size) are the real athlete ids that read did return, for code that ships the
 * set into a query; `size` is never 0, so a `hidden.size === 0` shortcut never skips the filter.
 */
export class AllowOnlyHidden extends Set<string> {
  constructor(readonly allowed: Set<string>, others: Iterable<string> = []) {
    super();
    for (const id of others) if (!allowed.has(id)) super.add(id);
  }
  override has(id: string): boolean {
    return !this.allowed.has(id);
  }
  override get size(): number {
    return Math.max(1, super.size);
  }
}

/** `hidden` plus `extra` (e.g. blocked members), keeping an allow list an allow list. */
export function hiddenPlus(hidden: Set<string>, extra: Iterable<string>): Set<string> {
  const more = [...extra];
  if (hidden instanceof AllowOnlyHidden) {
    const allowed = new Set([...hidden.allowed].filter((id) => !more.includes(id)));
    return new AllowOnlyHidden(allowed, [...hidden, ...more]);
  }
  return new Set([...hidden, ...more]);
}

export interface CallerVisibility {
  /** null = no restriction beyond the usual test-account hiding (real member, staff). */
  scope: TestCallerScope | null;
  /** Athlete ids whose rows this caller must not see. */
  hidden: Set<string>;
  /** Shorthand for `!hidden.has(id)`, null-safe (a row with no athlete is visible unless scoped). */
  sees(id: string | null | undefined): boolean;
  /** A read failed, so this is "only themselves" to be safe. For a list it is not an answer: nobody else's rows are missing, they are not known. */
  unread?: true;
}

type Viewer = { athleteId?: string | null; isStaff?: boolean };

/** Like testOnlyGroupIds, from rows already read. */
function testOnlyGroupsOf(rows: { id: string; group_id: string | null; status?: string | null }[], testIds: Set<string>): Set<string> {
  const real = new Set<string>();
  const test = new Set<string>();
  for (const r of rows) {
    if (!r.group_id || r.status === 'removed') continue;
    (testIds.has(r.id) ? test : real).add(r.group_id);
  }
  for (const g of real) test.delete(g);
  return test;
}

/**
 * The core of callerVisibility (lib/athletes/test-caller-scope.ts; routes use that one) from the
 * test ids already read. Fails CLOSED for a test caller: if the roster can't be read, the allow
 * list is the caller alone.
 */
export async function visibilityFromIds(db: SupabaseClient, viewer: Viewer, ids: Set<string>): Promise<CallerVisibility> {
  const me = viewer.athleteId || null;
  if (viewer.isStaff || !me || !ids.has(me)) {
    const hidden = hiddenTestAccountsFor(ids, viewer);
    return { scope: null, hidden, sees: (id) => !id || !hidden.has(id) };
  }
  let rows: { id: string; group_id: string | null; status?: string | null }[] = [];
  try {
    const { data, error } = await db.from('athletes').select('id, group_id, status');
    if (!error) rows = (data || []) as typeof rows;
  } catch {
    rows = [];
  }
  const groupIds = testOnlyGroupsOf(rows, ids);
  const athleteIds = new Set<string>([me]);
  for (const r of rows) if (r.group_id && groupIds.has(r.group_id) && ids.has(r.id) && r.status !== 'removed') athleteIds.add(r.id);
  const hidden = new AllowOnlyHidden(athleteIds, rows.map((r) => r.id));
  return { scope: { athleteIds, groupIds }, hidden, sees: (id) => !!id && athleteIds.has(id) };
}
