import { NextResponse } from 'next/server';
import { requireWebAdmin } from '@/lib/web-admin/gate';

export const dynamic = 'force-dynamic';

/**
 * GET /api/admin/web-admin/access → { ok: true, role, isSuperUser }
 * The desktop admin panel (/madregot-admin) asks this before it renders anything.
 * 401 no session · 403 not staff (requireStaffCaller) · 404 flag `web_admin` off for this caller.
 * Reads nothing beyond the caller's own session; the panel's data comes from the existing routes.
 */
export async function GET(request: Request) {
  const { denied, caller } = await requireWebAdmin(request);
  if (denied) return denied;
  return NextResponse.json({ ok: true, role: caller.role, isSuperUser: caller.isSuperUser });
}
