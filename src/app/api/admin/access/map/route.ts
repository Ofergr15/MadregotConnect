import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { hasRole } from '@/lib/auth/roles';
import { isFeatureEnabled } from '@/lib/features/server';
import { ACCESS_MAP_FEATURE, buildAccessMap } from '@/lib/access/access-map';

export const dynamic = 'force-dynamic';

const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

/**
 * GET /api/admin/access/map: who sees what, and who is with whom (lib/access/access-map). Admins and the super user, as the
 * other permission routes; an academy manager is not one. Flag `native_mgmt_access_map` (off → 404, asked after the role).
 * A part that was not read is null. Read only: 'פניות' is changed where it always was, PUT /api/features/inquiries_access/enablements.
 */
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!caller.isSuperUser && !hasRole(caller, 'admin')) return answer({ error: 'Admin access required', code: 'forbidden' }, 403);
  try {
    const db = createServerClient();
    if (!(await isFeatureEnabled(ACCESS_MAP_FEATURE, caller.athleteId, db as never))) return answer({ error: 'off', code: 'not_found' }, 404);
    return answer(await buildAccessMap(db));
  } catch (err) {
    console.error('[admin/access/map] failed:', (err as { code?: string } | null)?.code ?? (err as Error)?.name);
    return answer({ error: 'Failed to load the map', code: 'internal' }, 500);
  }
}
