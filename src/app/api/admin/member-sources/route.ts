import { NextResponse } from 'next/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { internalErrorBody } from '@/lib/api-error';
import { leaveScope } from '@/lib/lifecycle/access';
import { lifecycleOn } from '@/lib/lifecycle/events';
import { parseRange } from '@/lib/lifecycle/range';
import { countSources } from '@/lib/lifecycle/sources';
import { logCode } from '@/lib/log-code';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
const refuse = (status: number, code: string) => reply({ error: code, code }, status);

/**
 * GET /api/admin/member-sources?from=&to=: who joined in the range, by where they came from, and how many stayed. Counts only. Switch member_lifecycle, off = 404.
 * An admin: the club. The academy manager: academy members. Everybody else 403.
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
    return reply(await countSources(db, scope, range));
  } catch (error) {
    console.error('[lifecycle] sources failed:', logCode(error));
    return reply(internalErrorBody('Failed to load the sources'), 500);
  }
}
