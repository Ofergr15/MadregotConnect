import type { SupabaseClient } from '@supabase/supabase-js';
import { isSuperUser } from '@/lib/constants';
import { addressCarriesPowers } from '@/lib/auth/invite-token';
import { hasRole, heldRoles, STAFF_HOLDING_ROLES } from '@/lib/auth/roles';
import { isMissingColumn } from '@/lib/supabase/schema-drift';

/**
 * Whoever's identity is on a row (a Strava or Apple account, an address) signs in as that row. So an
 * identity goes onto somebody else's row only from a person who has every right that row gives.
 */
export interface RightsOf { isSuperUser?: boolean; canApprove?: boolean; role?: string | null; roles?: string[] | null }
interface PowerRow { email?: string | null; role?: string | null; extra_roles?: unknown; is_super_user?: boolean | null; is_approver?: boolean | null }

/**
 * Does this row give a right that `caller` does not have? `caller` null = nobody has proved who they are (a
 * join link), so any staff right is more. The owner has them all; an admin has every role, because admins
 * give them. Throws when it cannot be read: "could not check" is never "no".
 */
export async function rowGivesMore(db: SupabaseClient, athleteId: string, caller: RightsOf | null): Promise<boolean> {
  if (caller?.isSuperUser) return false;
  const read = (columns: string) => db.from('athletes').select(columns).eq('id', athleteId).maybeSingle();
  let { data, error } = await read('email, role, extra_roles, is_super_user, is_approver');
  // A database without the later columns has no such rights to give. One group at a time, as in lib/auth-session.
  for (const columns of ['email, role, is_super_user, is_approver', 'email, role']) {
    if (error && isMissingColumn(error)) ({ data, error } = await read(columns));
  }
  if (error) throw new Error(`rights: member unreadable (${error.code})`);
  const row = data as PowerRow | null;
  if (!row) return false;
  if (row.is_super_user === true || isSuperUser(row.email)) return true;
  if (!caller?.canApprove && (row.is_approver === true || await addressCarriesPowers(db, row.email))) return true;
  if (hasRole(caller, 'admin')) return false;
  return heldRoles(row.role, row.extra_roles).some((r) => STAFF_HOLDING_ROLES.includes(r) && !hasRole(caller, r));
}
