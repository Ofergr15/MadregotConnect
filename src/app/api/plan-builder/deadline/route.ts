import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { hasRole } from '@/lib/auth/roles';
import { cardFor, DEADLINE_FEATURE, deadlineWindow, OFF_SLOT } from '@/lib/plan-builder/deadline';
import { loadDeadlineFacts } from '@/lib/plan-builder/deadline-server';
import { messageApproval } from '@/lib/plan-builder/message-approval';
import { fail, staff } from '@/lib/plan-builder/route-helpers';
import { changeOverrides } from '@/lib/week-setup/server';
import { withOverride } from '@/lib/week-setup/model';
import { israelToday } from '@/lib/utils';

export const dynamic = 'force-dynamic';

/**
 * GET → { card }: what the staff's home says on Friday and Saturday about the coming week's plan (item 145), or null: switch
 * `coach_plan_deadline` off, another day, nothing of theirs, or everything is in and Saturday 14:00 passed. A coach gets the packs'
 * week (when it is theirs) and their own trainees by name, from Friday 12:00; a manager gets a count for each coach, from Friday
 * morning. `card` = lib/plan-builder/deadline DeadlineCard. Not read → 500, never "missing".
 */
export async function GET(req: NextRequest) {
  const { denied, me, caller } = await staff(req);
  if (denied) return denied;
  try {
    const db = createServerClient();
    const now = new Date();
    const w = deadlineWindow(now);
    if (!w || !(await clubSwitchOn(DEADLINE_FEATURE, db))) return NextResponse.json({ card: null });
    const who = { id: me, admin: caller.isSuperUser || hasRole(caller, 'admin'), academyManager: hasRole(caller, 'academy_manager') };
    if (w.early && !who.admin && !who.academyManager) return NextResponse.json({ card: null });
    const card = cardFor(await loadDeadlineFacts(db, w.week, now), w, who);
    return NextResponse.json({ card: card && { ...card, ...(await messageApproval(!card.club)) } });
  } catch (e) { return fail(e, 'plan deadline read failed'); }
}

/**
 * PUT { week, off } → { off }: "no plan this week", for the whole club. Admins only. The coaches then get no push and no card about it;
 * `off: false` takes it back. Nothing is sent. Another week than the one the card is about → 409.
 */
export async function PUT(req: NextRequest) {
  const { denied, caller } = await staff(req);
  if (denied) return denied;
  if (!caller.isSuperUser && !hasRole(caller, 'admin')) return NextResponse.json({ error: 'admin access required', code: 'admin_required' }, { status: 403 });
  if (caller.viewingAsBy) return NextResponse.json({ error: 'read-only while viewing as', code: 'view_as_read_only' }, { status: 403 });
  const body = await req.json().catch(() => null) as { week?: unknown; off?: unknown } | null;
  if (typeof body?.week !== 'string' || typeof body.off !== 'boolean') return NextResponse.json({ error: 'week and off required', code: 'bad_request' }, { status: 400 });
  const { week, off } = body;
  try {
    const db = createServerClient();
    const w = deadlineWindow(new Date());
    if (!w || w.week !== week || !(await clubSwitchOn(DEADLINE_FEATURE, db))) return NextResponse.json({ error: 'השבוע הזה כבר לא פתוח כאן. כדאי לרענן את המסך.', code: 'week_changed' }, { status: 409 });
    await changeOverrides(db, (store) => withOverride(store, week, OFF_SLOT, off ? { off: true } : null, israelToday()));
    return NextResponse.json({ off });
  } catch (e) { return fail(e, 'plan deadline not saved'); }
}
