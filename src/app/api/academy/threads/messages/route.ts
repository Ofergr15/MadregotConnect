import { NextResponse } from 'next/server';
import { academyThreadUrl } from '@/lib/academy/deep-links';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { getStreamServerClient, CHANNEL_TYPE } from '@/lib/stream/server';
import { academyChannelId, messagesForWorkout, seatFor, toThreadMessages, type StreamMessageLike } from '@/lib/academy/thread';
import { notifyAthlete } from '@/lib/push';
import { academyThreadMessageCopy, askCoachLeaderCopy } from '@/lib/notifications/copy';
import { ASK_COACH_LEADER_KIND, askCoachRecipients } from '@/lib/academy/ask-coach';
import { isFeatureEnabled } from '@/lib/features/server';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { coachIdsOf } from '@/lib/academy/trainee-coaches';
import { academyManagerAthleteIds } from '@/lib/academy/thread-server';
import { internalErrorBody } from '@/lib/api-error';
import { isCalendarDate } from '@/lib/calendar-date';
import { parseThreadPage, threadPageOf } from '@/lib/academy/paging';

export const dynamic = 'force-dynamic';

/** A message longer than this is a document, not a message. */
const TEXT_MAX = 2000;

/** How much history the read-only transcript carries. */
const HISTORY_LIMIT = 100;


/**
 * GET /api/academy/threads/messages?athleteId= — a thread's history, read on the
 * server, for the one viewer who must not connect to Stream: an admin viewing the
 * app as somebody (lib/auth/view-as.ts). Connecting would need a Stream token FOR
 * the viewed person, which could send and mark read at Stream directly; reading
 * here needs none, and `queryChannels` with no `user_id` touches nobody's read
 * state and creates nothing (a channel that does not exist yet reads as empty).
 *
 * Same three-way gate as the POST: the trainee, any of their coaches, or the manager.
 *
 * `?workoutDate=YYYY-MM-DD` narrows it to the conversation about one workout (screen 6 of
 * trainee-experience-v2): the coach's review of that day, then the last two messages
 * tagged with it (`messagesForWorkout`).
 *
 * Paging (Q-167, native hub): `?limit=` (1–100) takes the newest `limit` messages, and
 * `?before=<message id>` the ones older than that message (50 unless `limit` says). The
 * answer then carries `page: { limit, hasMore, nextBefore }`. With neither param it is the
 * newest HISTORY_LIMIT, exactly as before. Same gate either way. No path creates a
 * channel: a missing thread is an empty page with `hasMore: false` (T-24).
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
    const paging = parseThreadPage(params, HISTORY_LIMIT);
    if (!paging.ok) return NextResponse.json({ error: paging.error }, { status: 400 });
    const page = paging.page;

    const supabase = createServerClient();
    const { data: trainee, error } = await supabase
      .from('athletes')
      .select('id, name, is_academy, academy_coach_id')
      .eq('id', athleteId)
      .maybeSingle();
    if (error) return NextResponse.json({ error: 'Internal error' }, { status: 500 });
    if (!trainee) return NextResponse.json({ error: 'not found' }, { status: 404 });

    const isSelf = caller.athleteId === trainee.id;
    const coachIds = await coachIdsOf(supabase, trainee.id, trainee.academy_coach_id ?? null);
    const isMentor = !!caller.athleteId && coachIds.includes(caller.athleteId);
    if (!isAcademyManager(caller) && !isSelf && !isMentor) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    let raw: StreamMessageLike[] = [];
    let degraded = false;
    try {
      const stream = getStreamServerClient();
      // Every read starts with `queryChannels`, which only finds: a thread nobody has
      // opened yet is simply not there and reads as empty, nothing is created (T-24). A
      // page asks for one message more than it returns, so `hasMore` needs no second call.
      const want = page ? page.limit + 1 : HISTORY_LIMIT;
      const [channel] = await stream.queryChannels(
        { type: CHANNEL_TYPE, id: academyChannelId(trainee.id) },
        [{ last_message_at: -1 }],
        { limit: 1, message_limit: page?.before ? 0 : want, state: true, watch: false, presence: false },
      );
      if (channel && page?.before) {
        // Older than a message: only a channel's own query pages by id, and it is asked
        // of the channel `queryChannels` just found (never `client.channel(...)`, whose
        // query is get-or-create). No `user_id`, no watch, so nobody's read state moves.
        const res = await channel.query({
          messages: { limit: want, id_lt: page.before }, state: true, watch: false, presence: false,
        });
        raw = (res?.messages ?? []) as unknown as StreamMessageLike[];
      } else if (channel) {
        raw = (channel.state?.messages ?? []) as unknown as StreamMessageLike[];
      }
    } catch (err: unknown) {
      // A Stream outage must not blank the screen; same as the inbox, say so.
      console.error('GET /api/academy/threads/messages — Stream unavailable:', err);
      degraded = true;
    }

    let pageOut: { limit: number; hasMore: boolean; nextBefore: string | null } | null = null;
    if (page) {
      const sliced = threadPageOf(degraded ? [] : raw, page.limit);
      raw = sliced.messages;
      pageOut = sliced.page;
    }
    const messages = toThreadMessages(raw, { athleteId: trainee.id, mentorId: coachIds });
    return NextResponse.json({
      athleteId: trainee.id,
      name: trainee.name || trainee.id,
      mentorIds: coachIds,
      viewerId: caller.athleteId ?? null,
      seat: seatFor(caller.athleteId, trainee.id, coachIds),
      messages: workoutDate ? messagesForWorkout(messages, workoutDate) : messages,
      ...(pageOut ? { page: pageOut } : {}),
      ...(degraded ? { degraded: true } : {}),
    });
  } catch (err: unknown) {
    console.error('GET /api/academy/threads/messages error:', err);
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
    const coachIds = await coachIdsOf(supabase, trainee.id, trainee.academy_coach_id ?? null);
    const isMentor = coachIds.includes(caller.athleteId);
    if (!isManager && !isSelf && !isMentor) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    const stream = getStreamServerClient();
    const channel = stream.channel(CHANNEL_TYPE, academyChannelId(trainee.id));
    const sent = await channel.sendMessage({
      text,
      user_id: caller.athleteId,
      ...(workoutDate ? { workout_date: workoutDate } : {}),
    } as Record<string, unknown>);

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
    if (isSelf) {
      const managerIds = await academyManagerAthleteIds(supabase);
      let hearing = new Set<string>([...coachIds, ...managerIds]);
      if (await isFeatureEnabled('ask_coach_leader_routing', trainee.id, supabase).catch(() => false)) {
        const routed = await askCoachRecipients(supabase, { traineeId: trainee.id, coachIds, managerIds });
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
          await notifyAthlete({
            athleteId: r.id,
            kind: 'academy_message',
            actorAthleteId: caller.athleteId,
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
          });
        } catch (notifyError) {
          // The message is already in the thread. A failed push must not fail the send.
          console.error('Academy thread notification failed:', notifyError);
        }
      }));

    // The trainee's pack leader: who asked, never what (they are a runner, not staff).
    await Promise.all(leaders
      .filter(id => id !== caller.athleteId && !recipients.some(r => r.id === id))
      .map(async (id) => {
        try {
          await notifyAthlete({
            athleteId: id,
            kind: ASK_COACH_LEADER_KIND,
            actorAthleteId: caller.athleteId,
            copy: (locale) => askCoachLeaderCopy(locale, { name: author?.name ?? null }),
            url: '/dashboard',
            tag: `ask-coach-leader-${trainee.id}`,
            category: 'coach',
          });
        } catch (notifyError) {
          console.error('Ask-coach leader notification failed:', notifyError);
        }
      }));

    return NextResponse.json({ ok: true, id: sent?.message?.id ?? null });
  } catch (err: unknown) {
    console.error('POST /api/academy/threads/messages error:', err);
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
