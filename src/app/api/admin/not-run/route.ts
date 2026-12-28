import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { readGroupFilter } from '@/lib/admin/not-run';
import { loadNotRun } from '@/lib/admin/not-run-server';
import { weekChoiceOf } from '@/lib/week-choice';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/admin/not-run?group=<packId|none> — "מי עוד לא רץ": active members with no run this
 * activity week (Monday, the watch's week), per pack, with each one's last run day. Staff only.
 * `week=plan` counts from Sunday; the message route takes the same parameter, so both name the same people.
 * Names only — no email, phone or km. Messaging them is POST /api/admin/not-run/message (dry run).
 */
export async function GET(request: Request) {
  const { denied } = await requireStaffCaller(request);
  if (denied) return denied;
  const filter = readGroupFilter(new URL(request.url).searchParams.get('group'));
  if (!filter) return NextResponse.json({ error: 'group must be a pack id, "none" or omitted', code: 'bad_request' }, { status: 400 });
  try {
    const choice = weekChoiceOf(request);
    return NextResponse.json({ ...(await loadNotRun(createServerClient(), filter, new Date(), choice.startDay)), ...choice.echo });
  } catch (err) {
    console.error('[api/admin/not-run]', errorCode(err));
    return NextResponse.json({ error: 'Failed to load', code: 'internal' }, { status: 500 });
  }
}
