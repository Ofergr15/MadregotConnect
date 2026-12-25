import type { createServerClient } from '@/lib/supabase/server';
import { heldRoles, holdsStaffRole } from '@/lib/auth/roles';
import { COACH_ID, isStaffRole, isSuperUser } from '@/lib/constants';
import { isCoreRunner } from '@/lib/core-runner';
import { CLUB_ACCOUNT_ROLE } from '@/lib/notifications/prefs';
import { fetchAllRows } from '@/lib/supabase/paginate';

interface Row { id: string; email: string | null; role: string | null; extra_roles: string[] | null; is_core_runner: boolean | null; is_super_user: boolean | null }

/**
 * Who a new perk for core runners is told to: those of the club's broadcast audience (resolveAudience 'all', lib/push)
 * whom GET /api/perks shows it to. A failed read throws, so nobody is told rather than everybody.
 */
export async function corePerkAudience(db: ReturnType<typeof createServerClient>): Promise<string[]> {
  const rows = await fetchAllRows<Row>((from, to) => db.from('athletes')
    .select('id, email, role, extra_roles, is_core_runner, is_super_user').eq('coach_id', COACH_ID).order('id').range(from, to));
  return rows
    .filter((r) => r.role !== CLUB_ACCOUNT_ROLE)
    .filter((r) => isCoreRunner(r) || isStaffRole(r.role) || holdsStaffRole(heldRoles(r.role, r.extra_roles)) || r.is_super_user === true || isSuperUser(r.email))
    .map((r) => r.id);
}
