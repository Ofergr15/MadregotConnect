import type { SupabaseClient } from '@supabase/supabase-js';
import { isSuperUser, STAFF_ROLES } from '@/lib/constants';
import { heldRoles, holdsStaffRole } from '@/lib/auth/roles';
import { isClosedRow } from '@/lib/auth/closed-row';
import { membershipFor } from '@/lib/auth/membership';
import { isMissingColumn } from '@/lib/supabase/schema-drift';

/**
 * WHO MAY BE SENT WORKOUTS: nobody the club has not let in.
 *
 * A pending runner may connect and sync their own watch before approval (owner rule
 * 2026-12-02 / 12-03, lib/auth/approval-gate.ts). Connecting also re-sends "what is
 * waiting for the watch", and that asked only what the club had sent, never whether this
 * runner is in the club: a stranger's connect put the club's week on their watch.
 *
 * "Not approved" is `membershipFor(...) === 'pending'`, the reading requireSession uses:
 * an explicit `approved = false`, staff and super users excepted. A declined request
 * leaves the row at `approved = false`, so it is refused here too. An approved row still
 * at `status = 'invited'` is approved, and passes. A row staff removed (lib/auth/closed-row) is
 * refused whatever `approved` or its role still says: `membershipFor` calls it 'inactive'.
 *
 * ⚠️ FAILS CLOSED, unlike `isPendingActor` (lib/auth/pending-athletes.ts), which decides
 * about a notification: a read error, or a row that is not there, is "do not send".
 */
const BASE = 'id, approved, status, role, email';
/** Added by later migrations; a database without one still knows who is approved. */
const OPTIONAL = ['extra_roles', 'is_super_user'];

interface ApprovalRow {
  id: string;
  approved?: boolean | null;
  status?: string | null;
  role?: string | null;
  email?: string | null;
  extra_roles?: string[] | null;
  is_super_user?: boolean | null;
}

/**
 * Of these athletes, the ones workouts may be sent to. Never throws; empty when it cannot tell.
 * `orThrow` is for a caller that only COUNTS them (lib/coach/send-preview): to it, "could not tell" is not "nobody".
 */
export async function approvedForWatch(db: SupabaseClient, athleteIds: string[], opts: { orThrow?: boolean } = {}): Promise<Set<string>> {
  if (!athleteIds.length) return new Set();
  try {
    let optional = OPTIONAL;
    for (;;) {
      const { data, error } = await db.from('athletes').select([BASE, ...optional].join(', ')).in('id', athleteIds);
      if (!error) {
        return new Set(((data || []) as unknown as ApprovalRow[]).filter(isApproved).map((r) => r.id));
      }
      const gone = optional.find((c) => isMissingColumn(error, c));
      if (!gone) {
        if (opts.orThrow) throw error;
        console.error('[watch] approval unreadable, nothing sent:', error.message);
        return new Set();
      }
      optional = optional.filter((c) => c !== gone);
    }
  } catch (err) {
    if (opts.orThrow) throw err;
    console.error('[watch] approval unreadable, nothing sent:', (err as Error)?.message);
    return new Set();
  }
}

function isApproved(row: ApprovalRow): boolean {
  // The column was asked for, so a row without it is a read this cannot trust.
  if (row.approved === undefined) return false;
  if (isClosedRow(row)) return false;
  const staff = STAFF_ROLES.includes(row.role || 'runner') || holdsStaffRole(heldRoles(row.role, row.extra_roles))
    || row.is_super_user === true || isSuperUser(row.email);
  return membershipFor(row, staff) !== 'pending';
}

/** One athlete: the check at each door that writes a workout for a watch. */
export async function mayReceiveWorkouts(db: SupabaseClient, athleteId: string): Promise<boolean> {
  return (await approvedForWatch(db, [athleteId])).has(athleteId);
}

/** What a refused delivery reports to whoever asked for it. */
export const NOT_APPROVED_ERROR = 'Not sent: this runner is not approved yet, or approval could not be checked';
