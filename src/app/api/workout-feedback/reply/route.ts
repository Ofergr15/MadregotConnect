import { NextResponse } from 'next/server';
import { z } from 'zod';
import { parseJsonBody } from '@/lib/api/parse-body';
import { createServerClient } from '@/lib/supabase/server';
import { mayActFor, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { notifyAthlete } from '@/lib/push';
import { coachReplyCopy } from '@/lib/notifications/copy';
import { contentKey, keyed, repeatSince, stillToTell } from '@/lib/notifications/told';
import { feedbackReplyUrl } from '@/lib/academy/member-links';
import { staffScopeSince } from '@/lib/academy/staff-scope';
import { openFrom } from '@/lib/academy/coach-cover';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

const ReplyBody = z.looseObject({ feedbackId: z.string().optional(), reply: z.string().optional() });
const SeenBody = z.looseObject({ feedbackId: z.string().optional(), athleteId: z.string().optional() });

// POST /api/workout-feedback/reply { feedbackId, reply }
// A coach writes back on a post-workout feedback row. Staff-only (coach/admin/
// academy_coach via the DB, or super-user). Stores the reply on the row and
// pushes the athlete so they know the coach responded. `notified` in the answer: true = a
// phone took the push, false = none did, null = not known (also for the same words sent again, which tell nobody). Degrades gracefully if
// migration 036 (the coach_reply columns) hasn't been applied yet — returns 501
// with a clear message rather than a 500.
export async function POST(request: Request) {
  try {
    // Staff gate on the VERIFIED session. The actor used to be `actorEmail` from
    // the body, so anyone could post a "coach reply" under a coach's name and
    // push it to the athlete.
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.isSuperUser && !caller.isStaff) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    const parsed = await parseJsonBody(request, ReplyBody);
    if (!parsed.ok) return parsed.response;
    const { feedbackId, reply } = parsed.data;
    if (!feedbackId || typeof reply !== 'string' || !reply.trim()) {
      return NextResponse.json({ error: 'feedbackId and reply required' }, { status: 400 });
    }

    const supabase = createServerClient();

    // Find the feedback row + its athlete (for the push + activity link).
    const { data: fb, error: fbError } = await supabase
      .from('workout_feedback')
      .select('id, athlete_id, garmin_activity_id, created_at')
      .eq('id', feedbackId)
      .maybeSingle();
    if (fbError) throw fbError;
    if (!fb) return NextResponse.json({ error: 'feedback not found', code: 'not_found' }, { status: 404 });
    // `isStaff` includes academy coaches, and they answer only their own trainees'
    // feedback (decision 28.11, #204 — the same line the thread and "handled" routes
    // draw). Anyone else's row is a 404, as if it were not there: no reply, no push.
    // So is one from before the caller began to cover for the runner's coach: it is not in their list either.
    const { scope, from } = await staffScopeSince(supabase, caller, { orThrow: true });
    if ((scope && !scope.has(fb.athlete_id)) || !openFrom(from.get(fb.athlete_id), fb.created_at)) {
      return NextResponse.json({ error: 'feedback not found', code: 'not_found' }, { status: 404 });
    }

    // The same words from the same coach a moment ago (a second tap, a resend), and the runner was told: nothing more to do. Later they
    // are a new answer, to whatever the runner wrote since. Not read = as a first one.
    const told = { objectId: `${feedbackId}:${contentKey(reply.trim().slice(0, 2000), caller.email || null)}`, since: repeatSince() };
    const { data: was } = await supabase.from('workout_feedback').select('coach_reply, coach_reply_at, coach_reply_by').eq('id', feedbackId).maybeSingle();
    const held = was as { coach_reply?: string | null; coach_reply_at?: string | null; coach_reply_by?: string | null } | null;
    if (held?.coach_reply === reply.trim().slice(0, 2000) && (held.coach_reply_by ?? null) === (caller.email || null)
      && Date.parse(held.coach_reply_at ?? '') >= Date.parse(told.since) && !(await stillToTell('feedback_reply', told, [fb.athlete_id])).length) {
      return NextResponse.json({ success: true, notified: null });
    }

    const { error } = await supabase
      .from('workout_feedback')
      .update({
        coach_reply: reply.trim().slice(0, 2000),
        coach_reply_at: new Date().toISOString(),
        coach_reply_by: caller.email || null,
      })
      .eq('id', feedbackId);
    if (error) {
      // Column missing → migration 036 not yet applied. Say so clearly.
      if ((error as { code?: string }).code === '42703' || /coach_reply/.test(error.message || '')) {
        return NextResponse.json(
          { error: 'coach-reply columns not migrated yet (run migration 036)' },
          { status: 501 },
        );
      }
      throw error;
    }

    // Notify the athlete their coach replied. Best-effort — never fail the save.
    let notified: boolean | null = null;
    try {
      // An academy member lands on their board's day, not the club page (launch N22).
      const url = await feedbackReplyUrl(supabase, fb.athlete_id, fb.garmin_activity_id, fb.id);
      // Personalize with the coach's actual name/id when we can resolve it (there
      // can be more than one coach/admin account) — falls back to the generic
      // "המאמן" title. Best-effort, separate from the auth check above so it
      // never affects who's allowed to reply. Also grab their avatar_url so the
      // push shows the replying coach's actual photo instead of the app icon.
      let coachId = '';
      let coachName = '';
      let coachAvatarUrl = '';
      try {
        const { data: coachRow } = await supabase.from('athletes').select('id, name, avatar_url').eq('email', caller.email).maybeSingle();
        coachId = coachRow?.id || '';
        coachName = coachRow?.name?.trim() || '';
        coachAvatarUrl = coachRow?.avatar_url?.trim() || '';
      } catch { /* best-effort */ }
      const sent = await notifyAthlete({
        athleteId: fb.athlete_id,
        kind: 'feedback_reply',
        ...keyed('feedback_reply', told.objectId, fb.athlete_id),
        actorAthleteId: coachId || null,
        copy: (locale) => ({
          ...coachReplyCopy(locale, { coachName }),
          body: reply.trim().slice(0, 120),
        }),
        url,
        tag: `coach-reply-${feedbackId}`,
        category: 'coach',
        ...(coachAvatarUrl ? { icon: coachAvatarUrl } : {}),
      });
      if (sent?.delivered) notified = true;
      // A device that gave no answer may have shown it: that is "not known", not "no".
      else if (sent?.delivered === 0 && !sent.unsure) notified = false;
    } catch { /* push optional */ }

    return NextResponse.json({ success: true, notified });
  } catch (err: unknown) {
    console.error('POST /api/workout-feedback/reply error:', errorCode(err));
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}

// PATCH /api/workout-feedback/reply { feedbackId, athleteId }
// The athlete marks the coach's reply as seen (clears the "new reply" badge).
// Owner-only: the athleteId must own the feedback row. Idempotent; only stamps
// reply_seen_at once. Degrades gracefully if migration 036 isn't applied.
export async function PATCH(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;

    const parsed = await parseJsonBody(request, SeenBody);
    if (!parsed.ok) return parsed.response;
    const { feedbackId, athleteId } = parsed.data;
    if (!feedbackId || !athleteId) {
      return NextResponse.json({ error: 'feedbackId and athleteId required' }, { status: 400 });
    }
    // Clearing somebody else's "new reply" badge is harmless but pointless —
    // and it shouldn't be possible.
    if (!mayActFor(caller, athleteId)) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    const supabase = createServerClient();

    // Only stamp when this athlete owns the row and it isn't already seen.
    const { data, error } = await supabase
      .from('workout_feedback')
      .update({ reply_seen_at: new Date().toISOString() })
      .eq('id', feedbackId)
      .eq('athlete_id', athleteId)
      .is('reply_seen_at', null)
      .select('id');
    if (error) {
      if ((error as { code?: string }).code === '42703' || /reply_seen_at/.test(error.message || '')) {
        return NextResponse.json({ ok: true, migrated: false });
      }
      throw error;
    }
    return NextResponse.json({ ok: true, marked: (data || []).length });
  } catch (err: unknown) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
