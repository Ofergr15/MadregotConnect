import { NextResponse } from 'next/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { requireAcademyManager } from '@/lib/academy/pairing-server';
import { createServerClient } from '@/lib/supabase/server';
import { readReminderHours, unhandledEnabled } from '@/lib/academy/ask-coach-unhandled-server';
import {
  ASK_COACH_LEADER_REMINDER_HOURS, ASK_COACH_REMINDER_HOURS_KEY, ASK_COACH_REMINDER_HOURS_MAX, ASK_COACH_REMINDER_HOURS_MIN,
  validReminderHoursInput,
} from '@/lib/academy/ask-coach-unhandled';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/academy/threads/unhandled/settings → { reminderHours, isDefault, defaultHours, minHours, maxHours }
 * PUT /api/academy/threads/unhandled/settings { reminderHours: 1..168 } → the same shape
 *
 * G8: how long an ask-coach message may wait ("לא טופל") before the trainee's pack leader is reminded.
 * One club-wide value in app_settings `ask_coach_unhandled_hours` (no migration); the cron reminder and
 * GET /api/academy/threads/unhandled read it with a fallback of 12. GET is any staff (requireStaffCaller);
 * PUT is the academy manager or an admin only (requireAcademyManager, role sweep M7: iOS shows the editor
 * to managers only, AMScreens.swift:561), and is refused while viewing-as. 404 while `ask_coach_unhandled` is off (club scope).
 * Contract: docs/native-contracts/academy-threads-unhandled.md.
 */

function body(hours: number, isDefault: boolean) {
  return {
    reminderHours: hours,
    isDefault,
    defaultHours: ASK_COACH_LEADER_REMINDER_HOURS,
    minHours: ASK_COACH_REMINDER_HOURS_MIN,
    maxHours: ASK_COACH_REMINDER_HOURS_MAX,
  };
}

const notFound = () => NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 });

export async function GET(request: Request) {
  try {
    const { denied } = await requireStaffCaller(request);
    if (denied) return denied;
    const db = createServerClient();
    if (!(await unhandledEnabled(db))) return notFound();
    const { hours, isDefault } = await readReminderHours(db);
    return NextResponse.json(body(hours, isDefault));
  } catch (err: unknown) {
    console.error('GET /api/academy/threads/unhandled/settings error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const { denied, caller } = await requireAcademyManager(request);
    if (denied) return denied;
    if (caller.viewingAsBy) {
      return NextResponse.json({ error: 'Read-only while viewing as someone else', code: 'view_as' }, { status: 403 });
    }
    const db = createServerClient();
    if (!(await unhandledEnabled(db))) return notFound();
    const v = validReminderHoursInput(await request.json().catch(() => null));
    if (!v.ok) {
      return NextResponse.json({
        error: `reminderHours must be a whole number ${ASK_COACH_REMINDER_HOURS_MIN}–${ASK_COACH_REMINDER_HOURS_MAX}`,
        code: 'bad_request',
        field: 'reminderHours',
      }, { status: 400 });
    }
    const { error } = await db.from('app_settings')
      .upsert({ key: ASK_COACH_REMINDER_HOURS_KEY, value: String(v.value), updated_at: new Date().toISOString() }, { onConflict: 'key' });
    if (error) throw error;
    return NextResponse.json(body(v.value, false));
  } catch (err: unknown) {
    console.error('PUT /api/academy/threads/unhandled/settings error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
