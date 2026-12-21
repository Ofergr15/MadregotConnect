import { NextResponse } from 'next/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { hasRole } from '@/lib/auth/roles';

/**
 * Q-187 (owner decision 18.12): the club-wide management writes are admin-only — the super user or an
 * account holding the `admin` role, off the verified JWT. Same rule as /api/admin/notifications
 * (requireAdmin there). Staff-gating these let any coach change roles, delete a member, rewrite every
 * role's tab bar or broadcast to the club.
 */
export function isAdminCaller(caller: { isSuperUser?: boolean; role?: string | null; roles?: string[] | null } | null | undefined): boolean {
  if (!caller) return false;
  return caller.isSuperUser === true || hasRole(caller, 'admin');
}

export async function requireAdminCaller(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied, caller };
  if (!isAdminCaller(caller)) {
    return { denied: NextResponse.json({ error: 'Admin access required' }, { status: 403 }), caller };
  }
  return { denied: null, caller };
}
