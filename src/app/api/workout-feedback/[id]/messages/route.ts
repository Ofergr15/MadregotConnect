import { NextResponse } from 'next/server';
import { z } from 'zod';
import { parseJsonBody } from '@/lib/api/parse-body';
import { createServerClient } from '@/lib/supabase/server';
import { isClubStaff } from '@/lib/academy/staff-scope';
import { hasRole } from '@/lib/auth/roles';
import { letFirstFinish, notifyOnce, onceFor } from '@/lib/notifications/once';
import { coachReplyCopy } from '@/lib/notifications/copy';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { viewingOwnOf } from '@/lib/auth/view-as';
import { feedbackReplyUrl } from '@/lib/academy/member-links';
import { notifyCoachOfAnswer } from '@/lib/feedback/answer-notify';
import { requireTraineeAccess } from '@/lib/academy/pairing-server';
import { coverStart, openFrom } from '@/lib/academy/coach-cover';
import { coverOf } from '@/lib/academy/coach-cover-server';
import { painAnswerEyes } from '@/lib/feedback/pain-answer-readers';
import { coachReplyName } from '@/lib/feedback/coach-reply-name';
import { errorCode } from '@/lib/errors/swallowed';
import { clientIdOf, insertOnce } from '@/lib/api/client-id';

export const dynamic = 'force-dynamic';

const MessageBody = z.looseObject({ body: z.string().optional(), clientId: z.unknown().optional() });

/** Resolves whether the session may act on this feedback thread, and as which side —
 * the owning athlete (first: never "staff" on their own feedback), or staff, by every
 * role they hold. The staff scope is the feedback list's (staffAthleteScope): club staff
 * see every thread, an academy manager the academy's, an academy coach their own
 * trainees' (requireTraineeAccess — any of a trainee's coaches). Any other thread is
 * 'not_found' to staff so its existence doesn't leak (decision 28.11: feedback carries
 * pain and how the runner felt). */
async function resolveSide(
  request: Request,
  caller: VerifiedCaller,
  ownerAthleteId: string,
): Promise<{ side: 'athlete' | 'coach'; senderAthleteId: string; /** Here only by a cover: what was written before this moment (ms) is not theirs. */ coverFrom?: number } | 'not_found' | null> {
  const me = caller.athleteId;
  if (!me) return null;
  if (me === ownerAthleteId) return { side: 'athlete', senderAthleteId: me };
  if (!caller.isSuperUser && !caller.isStaff) return null;
  if (isClubStaff(caller)) return { side: 'coach', senderAthleteId: me };
  const { denied, pair } = await requireTraineeAccess(request, ownerAthleteId);
  // requireTraineeAccess lets a manager through for any club member; the list does not.
  // Whoever covers for one of their coaches today answers here too.
  const cover = denied ? await coverOf(createServerClient(), me, ownerAthleteId) : null;
  if (cover) return { side: 'coach', senderAthleteId: me, coverFrom: coverStart(cover) };
  if (denied || (hasRole(caller, 'academy_manager') && !pair?.isAcademy)) return 'not_found';
  return { side: 'coach', senderAthleteId: me };
}

/**
 * Is this thread open to somebody who covers since `from`? The answer was given since then, or something was written in the
 * thread since: the same threads as in their list (lib/feedback/cover-view.ts). A read that failed is an error, never a yes.
 */
async function openToCover(supabase: ReturnType<typeof createServerClient>, feedbackId: string, from: number): Promise<boolean> {
  const fb = await supabase.from('workout_feedback').select('created_at').eq('id', feedbackId).maybeSingle();
  if (fb.error) throw fb.error;
  if (openFrom(from, (fb.data as { created_at?: string | null } | null)?.created_at ?? null)) return true;
  const last = await supabase.from('workout_feedback_messages').select('created_at').eq('feedback_id', feedbackId)
    .order('created_at', { ascending: false }).limit(1);
  if (last.error) throw last.error;
  return openFrom(from, (last.data as Array<{ created_at: string }> | null)?.[0]?.created_at ?? null);
}

// GET /api/workout-feedback/[id]/messages
// Roadmap #1, Personal Chat & Feedback System — the thread for one feedback
// row (see migration 063). Marks the viewer's side as caught-up to "now" as
// a side effect, same as the old single-reply PATCH's reply_seen_at did.
//
// The viewer's identity comes from the session, never from the request: the
// `?viewerEmail=` this used to trust was enough to read any athlete's private
// thread by simply naming them.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;

    const supabase = createServerClient();
    const { data: fb, error: fbError } = await supabase
      .from('workout_feedback')
      .select('id, athlete_id, pain, created_at')
      .eq('id', id)
      .maybeSingle();
    if (fbError) throw fbError; // not read is not "gone": the app closes a thread that answers 404
    if (!fb) return NextResponse.json({ error: 'feedback not found', code: 'not_found' }, { status: 404 });

    const side = await resolveSide(request, caller, fb.athlete_id);
    if (side === 'not_found') return NextResponse.json({ error: 'feedback not found', code: 'not_found' }, { status: 404 });
    if (!side) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    // "View as" the runner: their conversation is not the reader's. A thread with nothing in it, as below.
    if (viewingOwnOf(caller, fb.athlete_id)) return NextResponse.json({ messages: [], coachReply: null, viewerSide: side.side });
    // A thread on a pain answer is about the pain: only for whoever may see it, as in the list. To
    // anybody else it is a thread with nothing in it (a refusal on these alone would say "pain"),
    // and it is not stamped as read: they did not read it.
    if (side.coverFrom !== undefined && !(await openToCover(supabase, id, side.coverFrom))) {
      return NextResponse.json({ error: 'feedback not found', code: 'not_found' }, { status: 404 });
    }
    if (side.side === 'coach' && side.coverFrom === undefined && fb.pain === true && !(await painAnswerEyes(supabase, caller, [fb.athlete_id], { cover: true }))(fb.athlete_id, fb.created_at)) {
      return NextResponse.json({ messages: [], coachReply: null, viewerSide: side.side });
    }

    const { data: all, error } = await supabase
      .from('workout_feedback_messages')
      .select('id, sender_athlete_id, body, created_at')
      .eq('feedback_id', id)
      .order('created_at', { ascending: true });
    if (error) {
      if ((error as { code?: string }).code === 'PGRST205') return NextResponse.json({ messages: [], viewerSide: side.side });
      throw error;
    }

    const rows = (all || []).filter((r: { created_at: string }) => openFrom(side.coverFrom, r.created_at));

    const senderIds = Array.from(new Set((rows || []).map((r: { sender_athlete_id: string }) => r.sender_athlete_id)));
    const { data: senderRows } = senderIds.length
      ? await supabase.from('athletes').select('id, name, avatar_url').in('id', senderIds)
      : { data: [] };
    const senderById = new Map(
      ((senderRows || []) as Array<{ id: string; name: string; avatar_url: string | null }>).map((s) => [s.id, s]),
    );

    const messages = (rows || []).map((r: { id: string; sender_athlete_id: string; body: string; created_at: string }) => {
      const sender = senderById.get(r.sender_athlete_id);
      return {
        id: r.id,
        body: r.body,
        createdAt: r.created_at,
        isMine: r.sender_athlete_id === side.senderAthleteId,
        senderName: sender?.name || null,
        senderAvatarUrl: sender?.avatar_url || null,
      };
    });

    // The staff tool's one-line answer (POST /api/workout-feedback/reply) lives on the feedback
    // row, not in the thread. A reader who has only the feedback id (a report about no run) gets
    // it here, signed. Its own read: a database without migration 036 still answers the thread.
    const { data: replyRow } = await supabase
      .from('workout_feedback')
      .select('coach_reply, coach_reply_at, coach_reply_by')
      .eq('id', id)
      .maybeSingle();
    const reply = replyRow as { coach_reply?: string | null; coach_reply_at?: string | null; coach_reply_by?: string | null } | null;
    const coachReply = reply?.coach_reply && openFrom(side.coverFrom, reply.coach_reply_at)
      ? { body: reply.coach_reply, createdAt: reply.coach_reply_at ?? null, senderName: await coachReplyName(supabase, reply) }
      : null;

    // Mark this side caught-up. Best-effort — a failed stamp shouldn't hide
    // the thread the viewer just successfully loaded. Never while an admin views
    // the app as this person (lib/auth/view-as.ts): it would mark THEIR thread read.
    if (!caller.viewingAsBy) try {
      const col = side.side === 'athlete' ? 'athlete_last_read_at' : 'coach_last_read_at';
      await supabase.from('workout_feedback').update({ [col]: new Date().toISOString() }).eq('id', id);
    } catch { /* best-effort */ }

    return NextResponse.json({
      messages, coachReply, viewerSide: side.side,
      ...(side.coverFrom === undefined ? {} : { coverFrom: new Date(side.coverFrom).toISOString() }),
    });
  } catch (err) {
    console.error('Failed to fetch feedback thread:', errorCode(err));
    return NextResponse.json({ error: 'Failed to fetch thread' }, { status: 500 });
  }
}

// POST /api/workout-feedback/[id]/messages { body, clientId? }   the same clientId again is the first message: one row, told once.
// Either side may post — the owning athlete, or staff (an academy coach only
// on their own trainee's thread, see resolveSide). Pushes the
// OTHER side: the runner under 'coach', the coach under 'management'.
//
// The sender is the session holder; the `senderEmail` this used to take from
// the body would have let anyone post as the coach.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    // Read-only while viewing as someone, like the GET's seen-stamp and the pain-report
    // writes: otherwise staff "viewing as" a runner would post AS that runner.
    if (caller.viewingAsBy) return NextResponse.json({ error: 'read-only while viewing as' }, { status: 403 });
    const parsed = await parseJsonBody(request, MessageBody);
    if (!parsed.ok) return parsed.response;
    const { body } = parsed.data;
    const clientId = clientIdOf(parsed.data.clientId);
    const trimmed = typeof body === 'string' ? body.trim().slice(0, 2000) : '';
    if (!trimmed) return NextResponse.json({ error: 'body is required' }, { status: 400 });

    const supabase = createServerClient();
    const { data: fb, error: fbError } = await supabase
      .from('workout_feedback')
      .select('id, athlete_id, garmin_activity_id')
      .eq('id', id)
      .maybeSingle();
    if (fbError) throw fbError;
    if (!fb) return NextResponse.json({ error: 'feedback not found', code: 'not_found' }, { status: 404 });

    const side = await resolveSide(request, caller, fb.athlete_id);
    if (side === 'not_found') return NextResponse.json({ error: 'feedback not found', code: 'not_found' }, { status: 404 });
    if (!side) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    if (side.coverFrom !== undefined && !(await openToCover(supabase, id, side.coverFrom))) {
      return NextResponse.json({ error: 'feedback not found', code: 'not_found' }, { status: 404 });
    }

    const { data: message, error, repeat } = await insertOnce<{ id: string; created_at: string; feedback_id?: string; body?: string }>(
      clientId,
      (own) => supabase.from('workout_feedback_messages').insert({ ...own, feedback_id: id, sender_athlete_id: side.senderAthleteId, body: trimmed }).select('id, created_at').single(),
      (own) => supabase.from('workout_feedback_messages').select('id, created_at, feedback_id, body').eq('id', own).eq('sender_athlete_id', side.senderAthleteId).maybeSingle(),
      (row) => row.feedback_id === id && row.body === trimmed,
    );
    if (error || !message) throw error;

    // The sender is caught up on their own message by definition.
    const myCol = side.side === 'athlete' ? 'athlete_last_read_at' : 'coach_last_read_at';
    if (!repeat) await supabase.from('workout_feedback').update({ [myCol]: message.created_at }).eq('id', id);

    // Push the OTHER side: a coach's message goes to the runner, a runner's answer to the
    // one coach who wrote in this thread last (lib/feedback/answer-notify.ts says who else,
    // and when nobody). It never fails the send: the message is already saved.
    const once = onceFor(clientId, message, repeat);
    await letFirstFinish(once);
    if (side.side === 'athlete') await notifyCoachOfAnswer(supabase, { feedbackId: id, runnerId: fb.athlete_id, firstAt: once?.firstAt });
    if (side.side === 'coach') {
      try {
        // notifyAthlete, not a bare push: it also writes the in-app notification row,
        // so a coach's message is in the bell list too (it only ever existed as a push,
        // and a dismissed push was gone for good).
        const { data: senderRow } = await supabase.from('athletes').select('name, avatar_url').eq('id', side.senderAthleteId).maybeSingle();
        const senderName = (senderRow as { name?: string } | null)?.name?.trim() || '';
        const senderAvatarUrl = (senderRow as { avatar_url?: string } | null)?.avatar_url?.trim() || '';
        // An academy member lands on their board's day, not the club page (launch N22).
        const url = await feedbackReplyUrl(supabase, fb.athlete_id, fb.garmin_activity_id, fb.id);
        await notifyOnce({
          athleteId: fb.athlete_id,
          kind: 'feedback_reply',
          actorAthleteId: side.senderAthleteId,
          // Only the frame follows the athlete's language — the message body is
          // whatever the coach actually typed.
          copy: (locale) => ({ ...coachReplyCopy(locale, { coachName: senderName }), body: trimmed.slice(0, 120) }),
          url,
          tag: `coach-reply-${id}`,
          category: 'coach',
          ...(senderAvatarUrl ? { icon: senderAvatarUrl } : {}),
        }, once);
      } catch { /* push optional */ }
    }

    return NextResponse.json({ id: message.id, createdAt: message.created_at });
  } catch (err) {
    console.error('Failed to post feedback message:', errorCode(err));
    return NextResponse.json({ error: 'Failed to send message' }, { status: 500 });
  }
}
