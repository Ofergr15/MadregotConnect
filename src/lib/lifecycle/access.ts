import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isAdminCaller } from '@/lib/auth/require-admin';
import { hasRole } from '@/lib/auth/roles';

// ═════════════════════════════════════════════════════════════════════════════
// Who may record and read why a member left (owner, 23.12). Pure, off the verified session.
//
//   admin / super user   every member
//   academy manager      academy members only (athletes.is_academy), never themselves
//   everybody else       nobody: a coach and an academy coach see THAT somebody left, not why
// ═════════════════════════════════════════════════════════════════════════════

type Caller = Pick<VerifiedCaller, 'isSuperUser' | 'role' | 'roles' | 'athleteId'>;
/** Whose leaves a caller sees: the whole club, the academy, or nobody. */
export type LeaveScope = 'club' | 'academy';

export function leaveScope(caller: Caller): LeaveScope | null {
  if (isAdminCaller(caller)) return 'club';
  return hasRole(caller, 'academy_manager') ? 'academy' : null;
}

export function mayHandleLeave(caller: Caller, member: { id: string; is_academy?: boolean | null }): boolean {
  const scope = leaveScope(caller);
  if (scope === 'club') return true;
  return scope === 'academy' && member.is_academy === true && caller.athleteId !== member.id;
}
