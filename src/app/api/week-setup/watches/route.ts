import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { canEdit } from '@/lib/week-setup/model';
import { loadOwners } from '@/lib/week-setup/server';
import { watchBatches } from '@/lib/week-setup/watch-batches';
import { NOTHING_TO_SEND } from '@/lib/plans/pack-copies';
import { isCalendarDate } from '@/lib/calendar-date';
import { messageApproval } from '@/lib/plan-builder/message-approval';
import { addDaysToDateStr } from '@/lib/utils';
import { firstOpenDay } from '@/lib/watch/local-day';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f-]{36}$/i;

// GET /api/week-setup/watches?week=YYYY-MM-DD[&only=id,id] → { planId, batches, runners } — the
// week's send to the watches, prepared (lib/week-setup/watch-batches). The screen posts it to
// /api/garmin/push-workouts as the planner does. The workouts' owner (or an admin).
// Prepares only: a GET never sends. 409 `nothing_to_send` when no runner would get anything, so the
// screens show a failure instead of going on to an empty send. `messageApproval`: as GET /api/week-setup.
export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const url = new URL(request.url);
  const week = url.searchParams.get('week') || '';
  if (!isCalendarDate(week)) return NextResponse.json({ error: 'week is required' }, { status: 400 });
  const only = (url.searchParams.get('only') || '').split(',').filter((x) => UUID.test(x));
  const supabase = createServerClient();
  const roles = caller.roles ?? [caller.role];
  const owners = await loadOwners(supabase).catch(() => null);
  if (!owners) return NextResponse.json({ error: 'Failed to load' }, { status: 500 });
  if (!canEdit('workouts', owners, { admin: caller.isSuperUser || roles.includes('admin'), coach: caller.isStaff })) {
    return NextResponse.json({ error: 'Not yours to send' }, { status: 403 });
  }
  const prepared = await watchBatches(supabase, week, only.length ? only : null);
  if (!prepared) return NextResponse.json({ error: 'no plan for the week' }, { status: 404 });
  // A week that is over: nobody to send it to. Not a 409, which the app reads as "already sent, it can't be changed".
  if (addDaysToDateStr(week, 6) < firstOpenDay()) return NextResponse.json({ ...prepared, batches: [] });
  if (!prepared.batches.length) return NextResponse.json(NOTHING_TO_SEND, { status: 409 });
  return NextResponse.json({ ...prepared, ...(await messageApproval(false)) });
}
