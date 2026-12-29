import { NextResponse } from 'next/server';
import { changeRole, isSuperUserNow, rolesOpen } from '@/lib/admin/super-roles';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { GRANTABLE_ROLES, type GrantableRole } from '@/lib/auth/roles';
import { looksLikeAthleteId } from '@/lib/auth/view-as';
import { errorCode } from '@/lib/errors/swallowed';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'private, no-store' };

/**
 * POST /api/admin/super/roles { athleteId, role, action: 'grant' | 'revoke', confirmName }: gives or takes one role.
 * The super user of the verified session alone, and not while viewing as somebody: an admin gets 403. `confirmName` is the saved name
 * of that person. The rules and the record are in lib/admin/super-roles.ts. Nobody is told.
 * Each switch is asked for the whole club, only after the 403: `super_user_roles` opens `role: 'admin'`, `super_user_all_roles` opens coach,
 * academy_coach and academy_manager. Both off: 404. The change can take a minute to count (session cache).
 */
export async function POST(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  const answer = (status: number, body: Record<string, unknown>) => NextResponse.json(body, { status, headers });
  if (caller.isSuperUser !== true || caller.viewingAsBy || !caller.athleteId) return answer(403, { error: 'forbidden', code: 'owner_only' });
  try {
    const db = createServerClient();
    const open = await rolesOpen(db);
    if (open === null) return answer(503, { error: 'The switch could not be read', code: 'read_failed' });
    if (!open.admin && !open.others) return answer(404, { error: 'Not found', code: 'feature_off' });
    if (open.others && !(await isSuperUserNow(db, caller.athleteId))) return answer(403, { error: 'forbidden', code: 'owner_only' });
    const body = (await request.json().catch(() => null)) as { athleteId?: unknown; role?: unknown; action?: unknown; confirmName?: unknown } | null;
    const roles: readonly unknown[] = open.others ? GRANTABLE_ROLES : ['admin'];
    if (!body || typeof body.athleteId !== 'string' || !looksLikeAthleteId(body.athleteId) || !roles.includes(body.role)
      || (body.action !== 'grant' && body.action !== 'revoke') || typeof body.confirmName !== 'string' || !body.confirmName.trim()) {
      return answer(400, { error: `athleteId, role${open.others ? '' : '=admin'}, action=grant|revoke and confirmName are required`, code: 'bad_request' });
    }
    const role = body.role as GrantableRole;
    if (role === 'admin' && !open.admin) return answer(404, { error: 'Not found', code: 'feature_off' });
    const done = await changeRole(db, { athleteId: caller.athleteId, email: caller.email }, {
      athleteId: body.athleteId, role, give: body.action === 'grant', confirmName: body.confirmName, exact: open.others,
    });
    return answer(done.status, done.body);
  } catch (err) {
    console.error('[admin/super/roles] failed:', errorCode(err));
    return answer(500, { error: 'The role could not be changed', code: 'failed' });
  }
}
