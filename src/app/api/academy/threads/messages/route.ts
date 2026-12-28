import { NextResponse } from 'next/server';
import { academyThreadUrl } from '@/lib/academy/deep-links';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { getStreamServerClient, CHANNEL_TYPE, upsertStreamUsersFromAthletes } from '@/lib/stream/server';
import { academyChannelId, messagesForWorkout, seatFor, toThreadMessages, type StreamMessageLike } from '@/lib/academy/thread';
import { letFirstFinish, notifyOnce, onceFor, type Once } from '@/lib/notifications/once';
import { academyThreadMessageCopy, askCoachLeaderCopy } from '@/lib/notifications/copy';
import { ASK_COACH_LEADER_KIND, askCoachRecipients } from '@/lib/academy/ask-coach';
import { isFeatureEnabled } from '@/lib/features/server';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { coachIdsOf } from '@/lib/academy/trainee-coaches';
import { coverStart, openFrom } from '@/lib/academy/coach-cover';
import { coverOf, coversTrainee, withCoverers, type CoverTo } from '@/lib/academy/coach-cover-server';
import { academyManagerAthleteIds, ensureAcademyThread, isMissingThread } from '@/lib/academy/thread-server';
import { otherSideReadUpTo, type ThreadReads } from '@/lib/academy/thread-ticks';
import { isYouthNow } from '@/lib/youth/world';
import { internalErrorBody } from '@/lib/api-error';
import { isCalendarDate } from '@/lib/calendar-date';
import { teammateHref } from '@/lib/athletes/profile-link';
import { errorCode } from '@/lib/errors/swallowed';
import { clientIdOf } from '@/lib/api/client-id';

export const dynamic = 'force-dynamic';

/** A message longer than this is a document, not a message. */
const TEXT_MAX = 2000;

/** How much history the read-only transcript carries. */
const HISTORY_LIMIT = 100;

/** Somebody who left the academy reads their old conversation and doesn't write in it (switch `academy_left_read_only`).
 * Staff still may, and an under-21 is not stopped, as before: nothing is decided for them. Not known who is = not stopped. */
async function leftReadsOnly(db: ReturnType<typeof createServerClient>, caller: VerifiedCaller, trainee: { id: string; is_academy?: boolean | null }): Promise<boolean> {
  if (caller.athleteId !== trainee.id || trainee.is_academy || isAcademyManager(caller)) return false;
  return await clubSwitchOn('academy_left_read_only', db) && !(await isYouthNow(db, trainee.id));
}


/**
 * GET /api/academy/threads/messages?athleteId= — a thread's history, read on the
 * server, for the one viewer who must not connect to Stream: an admin viewing the
 * app as somebody (lib/auth/view-as.ts). Connecting would need a Stream token FOR
 * the viewed person, which could send and mark read at Stream directly; reading
 * here needs none, and `queryChannels` with no `user_id` touches nobody's read
 * state and creates nothing (a channel that does not exist yet reads as empty).
 *
 * Same three-way gate as the POST: the trainee, any of their coaches, or the manager. And whoever covers for a coach today
 * (`covering: true`, lib/academy/coach-cover-server.ts): they read and write here, and never join the channel itself. That is
 * also what keeps the past from them: the chat service opens a conversation to a member whole, so the cut is made here, on every
 * read. `coverFrom` (ISO time): nothing from before it is in `messages`; an empty list does not mean that nobody ever wrote. `coverTo` (YYYY-MM-DD): the last day of it.
 *
 * `?workoutDate=YYYY-MM-DD` narrows it to the conversation about one workout (screen 6 of
 * trainee-experience-v2): the coach's review of that day, then the last two messages
 * tagged with it (`messagesForWorkout`).
 *
 * `otherReadUpTo` (ISO time or null, lib/academy/thread-ticks.ts): the other side of the conversation has read every
 * message until then. Only for the trainee and their coaches, and absent whenever there is nothing to say.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const params = new URL(request.url).searchParams;
    const athleteId = params.get('athleteId')?.trim() || caller.athleteId;
    const workoutDate = params.get('workoutDate')?.trim() || null;
    if (workoutDate && !isCalendarDate(workoutDate)) return NextResponse.json({ error: 'workoutDate must be YYYY-MM-DD' }, { status: 400 });
    if (!athleteId) return NextResponse.json({ error: 'athleteId required' }, { status: 400 });

    const supabase = createServerClient();
    const { data: trainee, error } = await supabase
      .from('athletes')
      .select('id, name, is_academy, academy_coach_id')
      .eq('id', athleteId)
      .maybeSingle();
    if (error) return NextResponse.json({ error: 'Internal error' }, { status: 500 });
    if (!trainee) return NextResponse.json({ error: 'not found' }, { status: 404 });

    const isSelf = caller.athleteId === trainee.id;
    const coachIds = await coachIdsOf(supabase, trainee.id, trainee.academy_coach_id ?? null, { orThrow: !isAcademyManager(caller) && !isSelf, unless: caller.athleteId });
    const isMentor = !!caller.athleteId && coachIds.includes(caller.athleteId);
    const cover = !isAcademyManager(caller) && !isSelf && !isMentor ? await coverOf(supabase, caller.athleteId, trainee.id) : null;
    const covering = !!cover;
    const coverFrom = cover && coverStart(cover);
    if (!isAcademyManager(caller) && !isSelf && !isMentor && !covering) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    let raw: StreamMessageLike[] = [];
    let reads: ThreadReads | null = null;
    let degraded = false;
    try {
      const stream = getStreamServerClient();
      const [channel] = await stream.queryChannels(
        { type: CHANNEL_TYPE, id: academyChannelId(trainee.id) },
        [{ last_message_at: -1 }],
        { limit: 1, message_limit: HISTORY_LIMIT, state: true, watch: false, presence: false },
      );
      raw = ((channel?.state.messages ?? []) as unknown as StreamMessageLike[]).filter((m) => openFrom(coverFrom, m.created_at));
      reads = (channel?.state ?? null) as unknown as ThreadReads | null;
    } catch (err: unknown) {
      // A Stream outage must not blank the screen; same as the inbox, say so.
      console.error('GET /api/academy/threads/messages — Stream unavailable:', errorCode(err));
      degraded = true;
    }

    const messages = toThreadMessages(raw, { athleteId: trainee.id, mentorId: coachIds });
    const otherReadUpTo = await otherSideReadUpTo(supabase, caller, trainee.id, reads);
    return NextResponse.json({
      athleteId: trainee.id,
      name: trainee.name || trainee.id,
      mentorIds: coachIds,
      viewerId: caller.athleteId ?? null,
      seat: seatFor(caller.athleteId, trainee.id, coachIds),
      ...(covering ? { covering: true, coverFrom: new Date(coverFrom!).toISOString(), coverTo: cover!.to } : {}),
      ...(await leftReadsOnly(supabase, caller, trainee) ? { canWrite: false } : {}),
      messages: workoutDate ? messagesForWorkout(messages, workoutDate) : messages,
      ...(otherReadUpTo === undefined ? {} : { otherReadUpTo }),
      ...(degraded ? { degraded: true } : {}),
    });
  } catch (err: unknown) {
    console.error('GET /api/academy/threads/messages error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

/**
 * POST /api/academy/threads/messages — say something in a trainee's thread.
 *
 * WHY THIS EXISTS AT ALL, given the client is already connected to Stream and could
 * send directly (and did, until this route): a message sent from the browser to
 * Stream never touches this app, so the app cannot notify anybody about it. Chat that
 * badges nothing and pushes nothing is quieter than the WhatsApp group it replaced,
 * which would make the whole thread a downgrade dressed as an upgrade.
 *
 * The cost is one server hop before the message appears. Realtime delivery is
 * unaffected — Stream still pushes it to everyone watching the channel the moment it
 * lands — so what is actually lost is the optimistic echo, and `ThreadTranscript`
 * already clears its composer optimistically to cover that.
 *
 * `clientId` (optional uuid, one per message) becomes the Stream message's id. Sent again after a lost answer, Stream refuses
 * it and the first message is the answer: nothing more is posted, and only whoever was not told is told.
 */
export async function POST(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.athleteId) {
      // No athlete row means no Stream identity to speak as. A staff account in that
      // state can read the thread but cannot be a person in it.
      return NextResponse.json({ error: 'no athlete identity' }, { status: 403 });
    }

    const body = await request.json().catch(() => ({}));
    const athleteId = String(body?.athleteId || '').trim() || caller.athleteId;
    const text = String(body?.text ?? '').trim().slice(0, TEXT_MAX);
    if (!text) return NextResponse.json({ error: 'text required', code: 'bad_request' }, { status: 400 });
    // Screen 6 says which workout the message is about; it rides as a custom field on the
    // Stream message, the way the review's `academy_feedback` does.
    const workoutDate = typeof body?.workoutDate === 'string' && isCalendarDate(body.workoutDate) ? body.workoutDate : null;

    const supabase = createServerClient();
    const { data: trainee, error } = await supabase
      .from('athletes')
      .select('id, name, is_academy, academy_coach_id')
      .eq('id', athleteId)
      .maybeSingle();
    if (error) return NextResponse.json({ error: 'Internal error' }, { status: 500 });
    if (!trainee) return NextResponse.json({ error: 'not found' }, { status: 404 });

    // The same three-way gate as POST /api/academy/threads, deliberately repeated
    // rather than trusting that the caller opened the thread first: opening and
    // posting are separate requests, and this one writes.
    const isManager = isAcademyManager(caller);
    const isSelf = caller.athleteId === trainee.id;
    const coachIds = await coachIdsOf(supabase, trainee.id, trainee.academy_coach_id ?? null, { orThrow: !isManager && !isSelf, unless: caller.athleteId });
    const isMentor = coachIds.includes(caller.athleteId);
    const covering = !isManager && !isSelf && !isMentor && await coversTrainee(supabase, caller.athleteId, trainee.id);
    if (!isManager && !isSelf && !isMentor && !covering) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    if (await leftReadsOnly(supabase, caller, trainee)) {
      return NextResponse.json({ error: 'left the academy', code: 'left_academy' }, { status: 403 });
    }

    const stream = getStreamServerClient();
    const channel = stream.channel(CHANNEL_TYPE, academyChannelId(trainee.id));
    const message = {
      text,
      user_id: caller.athleteId,
      ...(workoutDate ? { workout_date: workoutDate } : {}),
    } as Record<string, unknown>;
    const clientId = clientIdOf(body?.clientId);
    let firstAt = null as string | null;
    /** Null = this very message is in the conversation already. An id that carries something else is posted without it. */
    const post = async (to: typeof channel) => {
      if (!clientId) return to.sendMessage(message);
      try {
        return await to.sendMessage({ ...message, id: clientId });
      } catch (err) {
        if (!/already exists/i.test(String((err as Error)?.message ?? err))) throw err;
        const held = await stream.getMessage(clientId).then((r) => r.message, () => null);
        const mine = held?.user?.id === caller.athleteId && held.cid === `${CHANNEL_TYPE}:${academyChannelId(trainee.id)}`;
        if (!mine || (held.text !== text && held.type !== 'deleted')) return to.sendMessage(message);
        // A deleted one (no `firstAt`) is refused below: its words are not kept to compare, so new words can't be told from the old.
        firstAt = held.type === 'deleted' ? null : String(held.created_at ?? new Date().toISOString());
        return null;
      }
    };
    // Not a member of the channel, so nothing has made them a chat user on the way here.
    if (covering) await upsertStreamUsersFromAthletes(stream, supabase, [caller.athleteId]);
    let sent;
    try {
      sent = await post(channel);
    } catch (err) {
      if (!isMissingThread(err)) throw err;
      // Nobody opened this conversation yet, so nothing was posted: it is opened here by the
      // rules of POST /api/academy/threads (same gate above, same members), then sent once more.
      // Two first messages at once open one conversation: its id is the trainee's.
      // The refusals are 404, not that route's 409: the app says "the conversation was not found"
      // for a 404 and gives the text back, and "it may have been sent" for a 409.
      if (!trainee.is_academy) {
        return NextResponse.json({ error: 'not an academy trainee', code: 'not_academy' }, { status: 404 });
      }
      // A message never opens a conversation between a youth and adults (the owner decides that).
      // One that is already open is written to as before. Read now, not from the
      // cached list, and a failed read counts as a youth.
      if (await isYouthNow(supabase, trainee.id)) {
        return NextResponse.json({ error: 'the conversation is not open', code: 'thread_not_open' }, { status: 404 });
      }
      const opened = await ensureAcademyThread(stream, supabase, trainee.id, covering ? null : caller.athleteId);
      sent = await post(opened.channel);
    }
    // Removed since: it must not read as sent, and is not posted again. New words go under a new id.
    if (!sent && !firstAt) return NextResponse.json({ error: 'The message was deleted', code: 'deleted' }, { status: 409 });
    const messageId = sent ? sent.message?.id ?? null : clientId;
    const once: Once | null = messageId ? onceFor(clientId, { id: messageId, created_at: firstAt }, !sent) : null;
    await letFirstFinish(once);

    // ── Who hears about it ────────────────────────────────────────────────────
    //
    // NOT everyone in the channel. Every admin is a member, so notifying all members
    // would push every academy chat message to every admin — and an admin who mutes
    // the club's chat stops seeing the sign-ups too, because it is one toggle.
    //
    // So: staff writing reaches the trainee, and the trainee writing reaches ALL
    // their coaches (a shared trainee has several, all equal) AND the academy
    // managers (Ofer, 2026-10-19: the manager has authority over the whole academy
    // and must hear a trainee as it happens). The other coaches see a coach's
    // message in the thread itself, unpushed.
    //
    // The exception is a trainee nobody hears: no coach and no manager, so a message
    // from them would reach nobody at all. That falls back to the admins, because
    // "this one is nobody's job" is exactly when it has to reach somebody.
    //
    // T119 (`ask_coach_leader_routing`, default off, per trainee): the staff side is routed
    // (kind `ask_coach`, null = exactly the set below) and the leader of the trainee's OWN
    // pack gets a nudge without the text (lib/academy/ask-coach.ts).
    const recipients: Array<{ id: string; staff: boolean }> = [];
    const leaders: string[] = [];
    let coverTo: CoverTo = new Map();
    if (isSelf) {
      const managerIds = await academyManagerAthleteIds(supabase);
      const { ids: asked, coverTo: covers } = await withCoverers(supabase, trainee.id, coachIds, once?.firstAt ?? undefined);
      coverTo = covers;
      let hearing = new Set<string>([...asked, ...managerIds]);
      if (await isFeatureEnabled('ask_coach_leader_routing', trainee.id, supabase).catch(() => false)) {
        const routed = await askCoachRecipients(supabase, { traineeId: trainee.id, coachIds: asked, managerIds });
        hearing = new Set(routed.staff);
        leaders.push(...routed.leaders);
      }
      if (hearing.size) {
        for (const id of hearing) recipients.push({ id, staff: true });
      } else {
        const { data: admins } = await supabase
          .from('athletes')
          .select('id')
          .eq('role', 'admin');
        for (const a of admins || []) if (a.id) recipients.push({ id: a.id, staff: true });
      }
    } else {
      recipients.push({ id: trainee.id, staff: false });
    }

    const { data: author } = await supabase
      .from('athletes')
      .select('name')
      .eq('id', caller.athleteId)
      .maybeSingle();

    await Promise.all(recipients
      .filter(r => r.id !== caller.athleteId)
      .map(async (r) => {
        try {
          await notifyOnce({
            athleteId: r.id,
            kind: 'academy_message',
            actorAthleteId: caller.athleteId,
            ...(coverTo.has(r.id) ? { coverTo: coverTo.get(r.id) } : {}),
            copy: (locale) => academyThreadMessageCopy(locale, { name: author?.name ?? null, text }),
            // Straight to the conversation, from the recipient's side of it: staff
            // land on the threads tab with this trainee's open, the trainee on their
            // own thread's sheet. See lib/academy/deep-links.ts.
            url: academyThreadUrl({ recipientIsStaff: r.staff, traineeId: trainee.id }),
            // Per THREAD, not per message: a burst of three messages should replace
            // one banner rather than stack three, which is how a chat notification
            // behaves everywhere else on the phone.
            tag: `academy-thread-${trainee.id}`,
            // A trainee's own coach is not "the club's social firehose", so this is
            // 'coach' for them; staff read it as management traffic.
            category: r.staff ? 'management' : 'coach',
          }, once);
        } catch (notifyError) {
          // The message is already in the thread. A failed push must not fail the send.
          console.error('Academy thread notification failed:', errorCode(notifyError));
        }
      }));

    // The trainee's pack leader: who asked, never what (they are a runner, not staff).
    await Promise.all(leaders
      .filter(id => id !== caller.athleteId && !recipients.some(r => r.id === id))
      .map(async (id) => {
        try {
          await notifyOnce({
            athleteId: id,
            kind: ASK_COACH_LEADER_KIND,
            actorAthleteId: caller.athleteId,
            copy: (locale) => askCoachLeaderCopy(locale, { name: author?.name ?? null }),
            // Who asked; the leader is a runner and has no door into the thread.
            url: teammateHref(trainee.id) ?? '/dashboard',
            tag: `ask-coach-leader-${trainee.id}`,
            category: 'coach',
          }, once);
        } catch (notifyError) {
          console.error('Ask-coach leader notification failed:', errorCode(notifyError));
        }
      }));

    return NextResponse.json({ ok: true, id: messageId });
  } catch (err: unknown) {
    console.error('POST /api/academy/threads/messages error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
