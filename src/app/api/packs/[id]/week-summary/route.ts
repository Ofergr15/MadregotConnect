import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { planWeekStartOf, shiftWeekStart } from '@/lib/utils';
import { painEyes } from '@/lib/feedback/pain-server';
import type { SummaryItem } from '@/lib/packs/summary';
import { internalErrorBody } from '@/lib/api-error';
import { isCalendarDate } from '@/lib/calendar-date';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';


/**
 * GET /api/packs/:id/week-summary?week=YYYY-MM-DD — the cron's digest of the pack chat.
 * STAFF ONLY, leaders included in the refusal: items carry pain reports on named members, so a
 * caller gets only the pain items of members whose pain they may see (staffMaySeePain).
 * `painHidden: true` = there are members whose pain the caller may not see, whether or not any of
 * them reported: set only when an item was left out, it would say that somebody did.
 * `week` is normalised to its plan week (Sunday); absent = last week.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { denied, caller } = await requireStaffCaller(request);
    if (denied) return denied;
    const raw = new URL(request.url).searchParams.get('week');
    if (raw && !isCalendarDate(raw)) return NextResponse.json({ error: 'week must be YYYY-MM-DD' }, { status: 400 });
    // Absent = the week that last closed, which is the one the Sunday cron wrote.
    const weekStart = raw ? planWeekStartOf(raw) : shiftWeekStart(planWeekStartOf(), -1);
    const db = createServerClient();
    const { data, error } = await db.from('pack_week_summaries')
      .select('week_start, msg_by_day, items, attendance').eq('pack_id', id).eq('week_start', weekStart).maybeSingle();
    if (error) return NextResponse.json({ summary: null, migrationPending: true });
    if (!data) return NextResponse.json({ summary: null });
    const all = (Array.isArray(data.items) ? data.items : []) as SummaryItem[];
    const admin = caller.isSuperUser || (caller.roles ?? [caller.role]).includes('admin');
    const { data: members, error: membersError } = admin
      ? { data: [], error: null } : await db.from('athletes').select('id').eq('group_id', id);
    const people = [...new Set([
      ...((members || []) as Array<{ id: string }>).map((m) => m.id),
      ...all.flatMap((i) => (i.kind === 'pain' && i.athleteId ? [i.athleteId] : [])),
    ])];
    const sees = await painEyes(db, caller, people);
    const items = all.filter((i) => i.kind !== 'pain' || sees(i.athleteId));
    const painHidden = !!membersError || !people.every((id) => sees(id)) || items.length < all.length;
    return NextResponse.json({
      summary: {
        weekStart: data.week_start, msgByDay: data.msg_by_day, items, attendance: data.attendance,
        ...(painHidden ? { painHidden: true } : {}),
      },
    });
  } catch (err: any) {
    console.error('GET /api/packs/[id]/week-summary error:', errorCode(err));
    return NextResponse.json(internalErrorBody('failed'), { status: 500 });
  }
}
