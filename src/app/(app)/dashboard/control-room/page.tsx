'use client';

import { useApi } from '@/lib/api';
import { mayOpenControlRoom, type StaffGateMe } from '@/lib/auth/staff-pages';
import { ControlRoomScreen } from '@/components/admin/ControlRoomScreen';
import { StaffOnlyNotice } from '@/components/StaffOnlyNotice';
import { LoadError, Spinner } from '@/components/ui';

/**
 * /dashboard/control-room — the club's control room, at a URL of its own.
 *
 * It used to be reachable only as /dashboard's admin branch, which worked while an
 * admin account was assumed not to be anybody's member account. It is: every admin in
 * this club is a coach or the owner, and they all run (2026-09-07, the same call behind
 * `resolveNavItems` and ProfileGate). So /dashboard is their TRAINING home now, and the
 * control room needed somewhere to be.
 *
 * An admin with no athlete row still lands on it at /dashboard — nothing else on that
 * screen would have anything to say to them — so for that account this route is a
 * second door to the same screen, exactly as ADMIN_ACCOUNT_ITEM and PROFILE_ITEM share
 * /dashboard/profile. One implementation either way: see ControlRoomScreen.
 *
 * Admin-only, and by a notice rather than by redirect: everything on it comes from
 * /api/admin/overview, which is staff-gated server-side, so a non-admin who types the
 * URL is told the screen is the admins' rather than sent somewhere they did not ask for.
 */
export default function ControlRoomPage() {
  // The layout already loaded /api/auth/me (it gates every page on it), so SWR answers
  // from cache. Not useNavIdentity's effectiveRole: see mayOpenControlRoom.
  const { data: me, error, mutate } = useApi<StaffGateMe>('/api/auth/me');
  const allowed = mayOpenControlRoom(me);

  // Never nothing (R22 G3 #159): `null` here was an empty grey page for a coach (staff,
  // so past the shell's staff gate, but not an admin) and for a failed /api/auth/me,
  // and the blank probe filed both as "loaded empty". Each now says which it is.
  if (allowed === undefined && error) return <LoadError onRetry={() => { void mutate(); }} />;
  if (allowed === undefined) {
    return <div className="mt-20 flex justify-center"><Spinner size={32} /></div>;
  }
  if (!allowed) return <StaffOnlyNotice scope="admin" />;
  return <ControlRoomScreen />;
}
