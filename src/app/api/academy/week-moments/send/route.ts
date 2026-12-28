import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { planWeekStartOf } from '@/lib/utils';
import { isMomentKind } from '@/lib/academy/week-moments';
import { cancelScheduled, sendMoment, MomentsNotMigrated } from '@/lib/academy/week-moments-server';
import { HOUR_PASSED } from '@/lib/publish/passed-hour';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
// Shorter than the two minutes after which the tick goes on with a send that was cut (finishCutSends).
export const maxDuration = 60;

/**
 * POST { weekStart, kind, at? } — send the caller's saved moment now, or at `at` (ISO, future). The press IS the
 * send: a scheduled one goes out from the tick only because this was pressed (doc p.1: nothing on its own).
 * WHO: the author (JWT). 409 when there is nothing saved yet, or it was already sent; 422 (no_trainees) when the
 * coach has nobody to send it to: it is not marked as sent. `waiting` = some could not be reached; the tick goes on.
 * `at` that has passed, or is under a minute away: 422 `schedule_passed`, with the reason in `message` (today's app shows it, and
 * its hour sheet has "now"). Now = no `at`. The hour the message already waits for is answered as set: the tick sends it.
 * `at` that is not a time (null too) is 400: read as "now" it would go to everybody. To take a time back: DELETE.
 */
export async function POST(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (!caller.athleteId) return NextResponse.json({ error: 'no athlete identity' }, { status: 403 });
  // Gated rollout: academy_week_moments is enforced on the write and the send, not only in the app.
  if (!(await isFeatureEnabled('academy_week_moments', caller.athleteId).catch(() => false))) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  try {
    const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    if (!isMomentKind(b.kind)) return NextResponse.json({ error: 'kind is required' }, { status: 400 });
    const weekStart = planWeekStartOf(typeof b.weekStart === 'string' ? b.weekStart : null);
    const db = createServerClient();
    const { data: m, error } = await db.from('academy_week_moments').select('id, sent_at, scheduled_at')
      .eq('week_start', weekStart).eq('kind', b.kind).eq('author_id', caller.athleteId).maybeSingle();
    if (error && /does not exist|schema cache/i.test(error.message || '')) return NextResponse.json({ error: 'migration 212 not applied', code: 'migration_pending' }, { status: 503 });
    if (error) throw error;
    const row = m as { id: string; sent_at: string | null; scheduled_at: string | null } | null;
    if (!row) return NextResponse.json({ error: 'save it first', code: 'not_saved' }, { status: 409 });
    if (row.sent_at) return NextResponse.json({ error: 'already sent', code: 'sent' }, { status: 409 });
    const now = new Date();
    const at = typeof b.at === 'string' ? new Date(b.at) : null;
    if (b.at !== undefined && (!at || Number.isNaN(at.getTime()))) return NextResponse.json({ error: 'at must be a time', code: 'bad_time' }, { status: 400 });
    if (at && at.getTime() > now.getTime() + 60_000) {
      if (at.getTime() > now.getTime() + 8 * 86_400_000) return NextResponse.json({ error: 'at is too far ahead' }, { status: 400 });
      const { data: set, error: notSaved } = await db.from('academy_week_moments').update({ scheduled_at: at.toISOString(), updated_at: now.toISOString() })
        .eq('id', row.id).is('sent_at', null).select('id');
      if (notSaved) throw notSaved;
      if (!set?.length) return NextResponse.json({ error: 'already sent', code: 'sent' }, { status: 409 }); // it went out meanwhile
      return NextResponse.json({ scheduledAt: at.toISOString() });
    }
    if (at) {
      // The same request again, its first answer lost.
      if (row.scheduled_at && Date.parse(row.scheduled_at) === at.getTime()) return NextResponse.json({ scheduledAt: at.toISOString() });
      return NextResponse.json({ error: HOUR_PASSED.error, code: HOUR_PASSED.code, message: HOUR_PASSED.error }, { status: 422 });
    }
    const r = await sendMoment(db, row.id, now.toISOString());
    if (r.already) return NextResponse.json({ error: 'already sent', code: 'sent' }, { status: 409 });
    if (r.nobody) {
      return NextResponse.json({ error: 'no trainees', code: 'no_trainees', message: 'אין לך כרגע מתאמנים, ולכן ההודעה לא נשלחה. היא נשארה שמורה.' }, { status: 422 });
    }
    return NextResponse.json({ sentAt: now.toISOString(), recipients: r.sent, ...(r.waiting ? { waiting: r.waiting } : {}) });
  } catch (e) {
    if (e instanceof MomentsNotMigrated) return NextResponse.json({ error: 'Internal error', code: e.code }, { status: 503 });
    console.error('POST /api/academy/week-moments/send', errorCode(e));
    return NextResponse.json({ error: 'Failed to send' }, { status: 500 });
  }
}

/**
 * DELETE ?weekStart&kind — take back the send time of the caller's own message: it is a saved message again.
 * 200 { cancelled, scheduledAt: null }, also when no time was set. 409 `sent` with `sentAt` when it already went out,
 * 404 `not_saved` when the caller has none. Its own method, not `at: null`: a server from before it answers
 * 405, where `at: null` would have sent the message to everybody.
 */
export async function DELETE(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (!caller.athleteId) return NextResponse.json({ error: 'no athlete identity' }, { status: 403 });
  if (!(await isFeatureEnabled('academy_week_moments', caller.athleteId).catch(() => false))) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  try {
    const q = new URL(request.url).searchParams;
    const kind = q.get('kind');
    if (!isMomentKind(kind)) return NextResponse.json({ error: 'kind is required' }, { status: 400 });
    const r = await cancelScheduled(createServerClient(), { weekStart: planWeekStartOf(q.get('weekStart')), kind, authorId: caller.athleteId }, new Date().toISOString());
    if (r === 'cancelled') return NextResponse.json({ cancelled: true, scheduledAt: null });
    if (r === 'not_saved') return NextResponse.json({ error: 'nothing saved', code: 'not_saved' }, { status: 404 });
    return NextResponse.json({ error: 'already sent', code: 'sent', sentAt: r.sentAt }, { status: 409 });
  } catch (e) {
    if (e instanceof MomentsNotMigrated) return NextResponse.json({ error: 'Internal error', code: e.code }, { status: 503 });
    console.error('DELETE /api/academy/week-moments/send', errorCode(e));
    return NextResponse.json({ error: 'Failed to cancel' }, { status: 500 });
  }
}
