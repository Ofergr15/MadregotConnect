import { isAdminCaller } from '@/lib/auth/require-admin';
import { NextResponse } from 'next/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';

/**
 * Reading the scheduled list: staff. Writing it: an admin or the super user (Q-187; approvers
 * could before) — the same people as POST /api/admin/surveys —
 * and never while viewing as somebody.
 */
export async function composerGate(request: Request, write: boolean) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return { denied, caller };
  if (!write) return { denied: null, caller };
  if (caller.viewingAsBy) return { denied: NextResponse.json({ error: 'read-only while viewing as' }, { status: 403 }), caller };
  // Q-187 (owner decision 18.12): scheduling a message or poll to the club is admin-only — approvers no longer.
  const mayPublish = isAdminCaller(caller);
  if (!mayPublish) return { denied: NextResponse.json({ error: 'Not authorized.' }, { status: 403 }), caller };
  return { denied: null, caller };
}
