import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { loadWeek, weekStartOf } from '@/lib/week-setup/server';
import { canEdit } from '@/lib/week-setup/model';
import { redactLog, stepsOf } from '@/lib/week-setup/log';
import { isCalendarDate } from '@/lib/calendar-date';
import { messageApproval } from '@/lib/plan-builder/message-approval';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';


// GET /api/week-setup?week=YYYY-MM-DD → the week as "תחילת שבוע" shows it (lib/week-setup),
// and who is asking. Staff only; what each of them may change is decided on the owners.
// `messageApproval` ('needed' | 'unread', switch `send_approval_gate`): a send of the week to many runners has one message, which goes out only
// after an approval; 'unread' = promise none. Not there = off.
export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const raw = new URL(request.url).searchParams.get('week') || '';
  const week = isCalendarDate(raw) ? weekStartOf(raw) : weekStartOf();
  try {
    const [week_, approval] = await Promise.all([loadWeek(createServerClient(), week), messageApproval(false)]);
    const roles = caller.roles ?? [caller.role];
    const me = { id: caller.athleteId, admin: caller.isSuperUser || roles.includes('admin'), coach: caller.isStaff, approver: caller.canApprove };
    // A coach's own steps whole, the rest as status only (lib/week-setup/log redactLog, 10-24).
    const mine = stepsOf((sec) => canEdit(sec, week_.owners, me));
    return NextResponse.json({
      ...week_, ...approval,
      log: me.admin ? week_.log : redactLog(week_.log, mine),
      polls: me.admin || mine.includes('polls') ? week_.polls : week_.polls.map((p) => ({ ...p, question: '' })),
      plannedPolls: me.admin || mine.includes('polls') ? week_.plannedPolls : week_.plannedPolls.map((p) => ({ ...p, question: '', options: [] })),
      mine,
      me,
    });
  } catch (error) {
    console.error('[week-setup] load failed:', errorCode(error));
    return NextResponse.json({ error: 'Failed to load the week' }, { status: 500 });
  }
}
