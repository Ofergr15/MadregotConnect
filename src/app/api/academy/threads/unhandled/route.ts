import { NextResponse } from 'next/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { createServerClient } from '@/lib/supabase/server';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { traineeIdsOfCoach } from '@/lib/academy/trainee-coaches';
import { coverStart, openFrom } from '@/lib/academy/coach-cover';
import { coveredTrainees } from '@/lib/academy/coach-cover-server';
import { closeEnabled, loadUnhandled, readReminderHours, unhandledEnabled } from '@/lib/academy/ask-coach-unhandled-server';
import { dueForLeaderReminder } from '@/lib/academy/ask-coach-unhandled';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/academy/threads/unhandled — "לא טופל" (T120): every academy thread where the
 * trainee wrote last and no staff message came after, longest-waiting first.
 *
 * STAFF ONLY (requireStaffCaller), scoped like the inbox: a manager sees the whole academy,
 * a coach only their own trainees and, marked `covering: true`, those they cover today. The rows carry the newest message's text, so never a
 * runner — the pack leader's reminder is a separate push with no text in it.
 * `reminderHours` is the staff-set threshold (GET/PUT …/unhandled/settings, default 12).
 * `mayClose: true` (only then) = POST …/unhandled/close is open: a question can be closed without an answer.
 * 404 while `ask_coach_unhandled` is off (club scope).
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await requireStaffCaller(request);
    if (denied) return denied;
    const db = createServerClient();
    if (!(await unhandledEnabled(db))) return NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 });
    const own = isAcademyManager(caller) ? null : caller.athleteId ? await traineeIdsOfCoach(db, caller.athleteId, { orThrow: true }) : [];
    const covered = await coveredTrainees(db, caller.athleteId);
    const onlyIds = own && [...own, ...covered.keys()];
    const [{ rows: all, degraded }, { hours }, mayClose] = await Promise.all([loadUnhandled(db, { onlyIds }), readReminderHours(db), closeEnabled(db)]);
    // A question from before the first day of a cover is the coach's own, and in no count of whoever covers.
    const rows = all.filter((r) => { const c = own && covered.get(r.athleteId); return !c || openFrom(coverStart(c), r.askedAt); });
    return NextResponse.json({
      rows: rows.map((r) => ({ ...r, reminderDue: dueForLeaderReminder(r, hours), ...(covered.has(r.athleteId) ? { covering: true } : {}) })),
      count: rows.length,
      reminderHours: hours,
      scope: onlyIds ? 'coach' : 'academy',
      ...(degraded ? { degraded: true } : {}),
      ...(mayClose && !caller.viewingAsBy ? { mayClose: true } : {}),
    });
  } catch (err: unknown) {
    console.error('GET /api/academy/threads/unhandled error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
