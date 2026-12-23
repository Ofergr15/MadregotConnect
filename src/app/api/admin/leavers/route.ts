import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { internalErrorBody } from '@/lib/api-error';
import { errCode } from '@/lib/supabase/schema-drift';
import { leaveScope } from '@/lib/lifecycle/access';
import { loadLeavers } from '@/lib/lifecycle/leavers';
import { parseRange } from '@/lib/lifecycle/range';
import { lifecycleOn } from '@/lib/lifecycle/server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/admin/leavers?from=YYYY-MM-DD&to=YYYY-MM-DD: who left in the range and how many per reason
 * (docs/contracts/member-leave-sources.md). Flag member_lifecycle.
 * Admin: the club. Academy manager: academy members only, and fewer than 4 people are not split by reason.
 * Everybody else 403. Before migration 458 the list still answers, without reasons, and says so.
 */
export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const scope = leaveScope(caller);
  if (!scope) return NextResponse.json({ error: 'admin_required', code: 'admin_required' }, { status: 403 });
  const db = createServerClient();
  if (!(await lifecycleOn(db, caller.athleteId))) return NextResponse.json({ error: 'feature_off', code: 'feature_off' }, { status: 404 });
  const range = parseRange(new URL(request.url).searchParams);
  if (!range) return NextResponse.json({ error: 'bad_range', code: 'bad_range' }, { status: 400 });
  try {
    return NextResponse.json(await loadLeavers(db, scope, range), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('[lifecycle] leavers failed:', errCode(error));
    return NextResponse.json(internalErrorBody('Failed to load the leavers'), { status: 500 });
  }
}
