import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireContentLevel } from '@/lib/access/require-content';
import { sessionPhotosStatus, setSessionPhotosAuto } from '@/lib/quality-session/photos-server';
import { isCalendarDate } from '@/lib/calendar-date';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// GET -> { status } The staff card at the top of the feed on a quality day (mockup
//   session-photos-control): the folder, the last check, what was found. Null when there
//   is no folder for today (or yesterday, until 15:00), or before 07:00.
// PATCH { date, auto } -> { ok } The day's "לפרסם לבד". Nothing saved is never ok: 409 day_not_current (ON for a day
//   that is not the card's day now; OFF is taken for any day), 404 no_folder, 500 not_saved.
export async function GET(request: Request) {
  const { denied } = await requireContentLevel(request, 'photos', 1, (u) => u.isSuperUser || u.isStaff || !!u.canApprove);
  if (denied) return denied;
  try {
    return NextResponse.json({ status: await sessionPhotosStatus(createServerClient()) });
  } catch (err) {
    console.error('[session-photos/status] failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to load' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const { denied } = await requireContentLevel(request, 'photos', 3, (u) => u.isSuperUser || u.isStaff || !!u.canApprove);
  if (denied) return denied;
  const b = (await request.json().catch(() => null)) as { date?: string; auto?: boolean } | null;
  if (!b?.date || !isCalendarDate(b.date)) return NextResponse.json({ error: 'date required' }, { status: 400 });
  try {
    const did = await setSessionPhotosAuto(createServerClient(), b.date, b.auto === true);
    if (did === 'day_not_current') return NextResponse.json({ error: 'That day is no longer the current one', code: did }, { status: 409 });
    if (did === 'no_folder') return NextResponse.json({ error: 'No folder for that day', code: did }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[session-photos/status] not saved:', errorCode(err));
    return NextResponse.json({ error: 'Not saved', code: 'not_saved' }, { status: 500 });
  }
}
