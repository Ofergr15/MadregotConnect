import { isStaffRole } from '@/lib/constants';

// Who the web may OFFER a staff write to on the coach space's runner card. It mirrors the
// server gate the write routes share — requireStaffCaller / mayActFor (lib/auth/self-or-staff):
// the super user or any staff role (primary or extra, migration 127), from the verified
// GET /api/auth/me — and their "read-only while viewing as" 403. A control drawn for anyone
// else would only ever tap into a 403.

export interface MeForStaffWrite {
  role?: string | null;
  roles?: string[] | null;
  isSuper?: boolean;
}

export function staffMayWrite(me: MeForStaffWrite | null | undefined, viewingAs: boolean): boolean {
  if (!me || viewingAs) return false;
  if (me.isSuper) return true;
  return isStaffRole(me.role) || (me.roles ?? []).some((r) => isStaffRole(r));
}
