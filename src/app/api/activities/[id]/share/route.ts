import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { hasRole } from '@/lib/auth/roles';
import { featureKnown } from '@/lib/features/server';
import { managerRunShare } from '@/lib/share/manager-run';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'private, no-store' };
const no = (status: number, code: string) => NextResponse.json({ error: code, code }, { status, headers: NO_STORE });

/**
 * GET /api/activities/{id}/share — a runner's run for a manager to share, with nothing about who ran it.
 *
 * `{ run }`, the fields of ManagerRunShare (lib/share/manager-run.ts). For an admin or the super user only: not a coach, an academy
 * manager or a pack leader. Switch `manager_share_run`, for the caller, off by default.
 *
 * 404 `feature_off`: the switch is off. 503 `unavailable`: it was not read. 403 `view_as_read_only`: while viewing as somebody.
 * 403 `forbidden`: not a manager. 404 `run_not_shareable`: this run is not shared, and the answer never says why; an id that is not
 * there and a read that failed are the same answer.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  const db = createServerClient();
  const on = caller.athleteId ? await featureKnown('manager_share_run', caller.athleteId, db).catch(() => null) : false;
  if (on === null) return no(503, 'unavailable');
  if (!on) return no(404, 'feature_off');
  if (caller.viewingAsBy) return no(403, 'view_as_read_only');
  if (!caller.isSuperUser && !hasRole(caller, 'admin')) return no(403, 'forbidden');
  const { id } = await params;
  const run = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? await managerRunShare(db, id) : null;
  return run ? NextResponse.json({ run }, { headers: NO_STORE }) : no(404, 'run_not_shareable');
}
