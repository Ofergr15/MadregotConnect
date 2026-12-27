import { NextResponse } from 'next/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { internalErrorBody } from '@/lib/api-error';
import { leaveScope } from '@/lib/lifecycle/access';
import { lifecycleOn } from '@/lib/lifecycle/events';
import { loadLeavers } from '@/lib/lifecycle/leavers';
import { parseRange } from '@/lib/lifecycle/range';
import { loadAcquisitions } from '@/lib/lifecycle/sources';
import { logCode } from '@/lib/log-code';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
const refuse = (status: number, code: string) => reply({ error: code, code }, status);

/**
 * GET /api/admin/leavers?from=YYYY-MM-DD&to=YYYY-MM-DD: who left in the range, and how many for each reason. Switch member_lifecycle, off = 404.
 * An admin: the club. The academy manager: academy members only, and fewer than 4 people are not split by reason.
 * Everybody else 403. Before the history table is there the list still answers, without reasons, and says so.
 */
export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const db = createServerClient();
  if (!(await lifecycleOn(db, caller.athleteId))) return refuse(404, 'feature_off');
  const scope = leaveScope(caller);
  if (!scope) return refuse(403, 'admin_required');
  const range = parseRange(new URL(request.url).searchParams);
  if (!range) return refuse(400, 'bad_range');
  try {
    const [list, kept] = await Promise.all([loadLeavers(db, scope, range), loadAcquisitions(db)]);
    return reply({ ...list, people: list.people.map((p) => ({ ...p, source: kept?.get(p.id)?.acquisition?.source ?? null })) });
  } catch (error) {
    console.error('[lifecycle] leavers failed:', logCode(error));
    return reply(internalErrorBody('Failed to load the leavers'), 500);
  }
}
