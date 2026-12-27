import { NextResponse } from 'next/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { createServerClient } from '@/lib/supabase/server';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { traineeIdsOfCoach } from '@/lib/academy/trainee-coaches';
import { closeEnabled, loadUnhandled, readReminderHours, unhandledEnabled } from '@/lib/academy/ask-coach-unhandled-server';
import { dueForLeaderReminder } from '@/lib/academy/ask-coach-unhandled';
import { internalErrorBody } from '@/lib/api-error';

export const dynamic = 'force-dynamic';

/**
 * GET /api/academy/threads/unhandled — "לא טופל" (T120): every academy thread where the
 * trainee wrote last and no staff message came after, longest-waiting first.
 *
 * STAFF ONLY (requireStaffCaller), scoped like the inbox: a manager sees the whole academy,
 * a coach only their own trainees. The rows carry the newest message's text, so never a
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
    const onlyIds = isAcademyManager(caller) ? null : caller.athleteId ? await traineeIdsOfCoach(db, caller.athleteId, { orThrow: true }) : [];
    const [{ rows, degraded }, { hours }, mayClose] = await Promise.all([loadUnhandled(db, { onlyIds }), readReminderHours(db), closeEnabled(db)]);
    return NextResponse.json({
      rows: rows.map((r) => ({ ...r, reminderDue: dueForLeaderReminder(r, hours) })),
      count: rows.length,
      reminderHours: hours,
      scope: onlyIds ? 'coach' : 'academy',
      ...(degraded ? { degraded: true } : {}),
      ...(mayClose && !caller.viewingAsBy ? { mayClose: true } : {}),
    });
  } catch (err: unknown) {
    console.error('GET /api/academy/threads/unhandled error:', err);
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
