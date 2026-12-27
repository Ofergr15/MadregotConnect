import { isAdminCaller } from '@/lib/auth/require-admin';
import { hasRole } from '@/lib/auth/roles';

/**
 * WHOSE pack this caller may change with POST /api/admin/pack-move, and nothing else: no other route asks this.
 *   'all'      an admin or a club coach: every member of the club
 *   'academy'  an academy manager (RR-23): people who are in the academy at the moment of the move
 *   'none'     everybody else, an academy coach included; and nobody while viewing as someone
 * GET /api/me/capabilities answers it as `packs.move`, so the app shows the button only where the server will agree.
 */
export type PackMoveRight = 'all' | 'academy' | 'none';

type Caller = { isSuperUser?: boolean; role?: string | null; roles?: string[] | null; viewingAsBy?: string | null };

export function packMoveRight(caller: Caller | null | undefined): PackMoveRight {
  if (!caller || caller.viewingAsBy) return 'none';
  if (isAdminCaller(caller) || hasRole(caller, 'coach')) return 'all';
  return hasRole(caller, 'academy_manager') ? 'academy' : 'none';
}

/** In the academy now: the flag, and a person the club let in who has not left. A row without an answer is a no. */
export function inAcademyNow(a: { is_academy?: boolean | null; approved?: boolean | null; status?: string | null } | null | undefined): boolean {
  return !!a && a.is_academy === true && a.approved !== false && a.status !== 'removed' && a.status !== 'inactive';
}
