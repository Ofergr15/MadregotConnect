/**
 * GET /api/staff/attention
 *
 * What is waiting for a coach, as counts: the dot on the "ניהול" tab and the
 * numbers on the Management page's "היום" tiles (Ofer, 2026-10-17: the bar keeps
 * one door for staff, and the door says when something is behind it).
 *
 *  - pain:       feedback reporting pain that no coach has answered yet
 *  - wantsReply: the rest of what is waiting — a request for feedback, a comment
 *  - people:     how many runners those are (one card each on the screen)
 *
 * "Waiting" is lib/feedback/waiting.ts — the same rule as the "מחכים לך" tab (2026-10-19).
 * It used to count every pain of the last 3 days, answered or not, and a request as
 * waiting until `coach_reply` was set — which the thread's messages never set.
 *
 * Pain outside the caller's reach (staffMaySeePain) is not counted, nor is the comment that came
 * with it: the list hides both, and a count nobody can open is itself the news. A request for
 * an answer on the same feedback still counts.
 *
 * Scoped by `staffScopeSince` (club staff: everyone; an academy manager: the
 * academy; an academy coach: their own trainees). Read straight from
 * `workout_feedback` — GET /api/workout-feedback marks threads read, and a badge
 * must never clear the unread state it is counting.
 */
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { inScope, staffScopeSince } from '@/lib/academy/staff-scope';
import { openFrom } from '@/lib/academy/coach-cover';
import { addDaysToDateStr, israelToday } from '@/lib/utils';
import { painAnswerEyes } from '@/lib/feedback/pain-answer-readers';
import { WAITING_DAYS, isWaiting } from '@/lib/feedback/waiting';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.isSuperUser && !caller.isStaff) {
      return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
    }
    const supabase = createServerClient();
    const today = israelToday();
    const since = `${addDaysToDateStr(today, -WAITING_DAYS)}T00:00:00Z`;
    // The thread messages by date, in the same wave — not `.in(feedback_id, <every id>)`
    // after it: that long list was the slowest read on the staff tab bar (16 s once under
    // load, 2026-10-20). A message is never older than its feedback, so the window holds them all.
    // Paged (fetchAllRows, ordered by id): a plain select stops at PostgREST's 1000 rows
    // without a word, and sixty days of the club's thread messages pass that — a dropped
    // coach message turned an answered feedback back into "waiting". A failed message
    // read now zeroes the badge like a failed feedback read, instead of counting every
    // answered thread as waiting.
    type Row = { id: string; athlete_id: string; garmin_activity_id: number | null; created_at: string; pain: boolean | null; wants_feedback: boolean | null; comment: string | null; coach_reply_at: string | null };
    type Msg = { feedback_id: string; sender_athlete_id: string; created_at: string };
    let reach: Awaited<ReturnType<typeof staffScopeSince>>, data: Row[], msgs: Msg[];
    try {
      [reach, data, msgs] = await Promise.all([
        staffScopeSince(supabase, caller, { orThrow: true }),
        fetchAllRows<Row>((from, to) => supabase
          .from('workout_feedback')
          .select('id, athlete_id, garmin_activity_id, created_at, pain, wants_feedback, comment, coach_reply_at')
          .gte('created_at', since)
          .or('pain.eq.true,wants_feedback.eq.true,comment.not.is.null')
          .order('id')
          .range(from, to)),
        fetchAllRows<Msg>((from, to) => supabase
          .from('workout_feedback_messages')
          .select('id, feedback_id, sender_athlete_id, created_at')
          .gte('created_at', since)
          .order('id')
          .range(from, to)),
      ]);
    } catch {
      return NextResponse.json({ pain: 0, wantsReply: 0, people: 0, total: 0 });
    }
    const scoped = inScope(data, reach.scope, (r) => r.athlete_id)
      // Whoever covers for a coach: only what was given since they do.
      .filter((r) => openFrom(reach.from.get(r.athlete_id), r.created_at));
    const sees = await painAnswerEyes(supabase, caller, scoped.flatMap((r) => (r.pain ? [r.athlete_id] : [])), { cover: true });
    const rows = scoped.map((r) => (r.pain && !sees(r.athlete_id, r.created_at) ? { ...r, pain: null, comment: null } : r));
    const owner = new Map(rows.map((r) => [r.id, r.athlete_id]));
    const thread = new Map<string, Array<{ createdAt: string; fromStaff: boolean }>>();
    for (const m of msgs) {
      if (!owner.has(m.feedback_id)) continue;
      thread.set(m.feedback_id, [...(thread.get(m.feedback_id) || []), { createdAt: m.created_at, fromStaff: m.sender_athlete_id !== owner.get(m.feedback_id) }]);
    }
    const waiting = rows.filter((r) => isWaiting({
      id: r.id, athleteId: r.athlete_id, activityId: r.garmin_activity_id, createdAt: r.created_at, pain: r.pain, wantsFeedback: r.wants_feedback,
      comment: r.comment, coachReplyAt: r.coach_reply_at, messages: thread.get(r.id) || [],
    }));
    const pain = waiting.filter((r) => r.pain).length;
    const wantsReply = waiting.length - pain;
    const people = new Set(waiting.map((r) => r.athlete_id)).size;
    return NextResponse.json(
      { pain, wantsReply, people, total: pain + wantsReply },
      { headers: { 'Cache-Control': reach.from.size ? 'private, no-store' : 'private, max-age=60' } },
    );
  } catch (error) {
    console.error('staff attention error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to load' }, { status: 500 });
  }
}
