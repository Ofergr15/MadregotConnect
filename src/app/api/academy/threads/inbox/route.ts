import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { COACH_ID } from '@/lib/constants';
import { getStreamServerClient, CHANNEL_TYPE, upsertStreamUsersFromAthletes } from '@/lib/stream/server';
import {
  academyChannelId,
  buildInbox,
  snapshotFromMessages,
  type ThreadMessageRef,
  type ThreadSnapshot,
} from '@/lib/academy/thread';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { coachIdsByTrainee, coachesOf, coachesTrainee } from '@/lib/academy/trainee-coaches';
import { coverStart, openFrom } from '@/lib/academy/coach-cover';
import { coveredTrainees } from '@/lib/academy/coach-cover-server';
import { readersShownTo } from '@/lib/chat-receipts';
import { readAtOf, rowsThatShowRead, type ThreadReads } from '@/lib/academy/thread-ticks';
import { isRosterTrainee } from '@/lib/academy/report';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/academy/threads/inbox — "what is waiting for me", ranked.
 *
 * STAFF ONLY, and scoped the same way `/api/academy/members` is: a manager sees
 * every pair because that is the job, and a coach sees only the trainees assigned
 * to them. Enforced here and not in the component, for the same reason as there —
 * this payload names every trainee, so a coach filtering client-side would still
 * have been handed the whole academy.
 *
 * The ORDER is not computed here. It comes from `buildInbox`, which is pure and
 * tested, because a row in the wrong place is a person who does not get answered.
 * This route's whole job is to assemble honest snapshots and hand them over.
 */

/**
 * How far back to read each thread.
 *
 * Only the newest message per side is needed, so this is a window and not a
 * history: `snapshotFromMessages` documents why a truncated window still
 * classifies correctly. Twenty keeps the payload small on a club of twenty
 * threads without ever missing the message that decides who spoke last.
 */
const MESSAGE_WINDOW = 20;

/** Stream caps `queryChannels` at 30 per call. The club is 20, but pages anyway. */
const CHANNEL_PAGE = 30;

export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.isSuperUser && !caller.isStaff) {
      return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
    }
    // `?scope=coach` narrows a manager in their coach view to their own trainees (launch N19).
    const params = new URL(request.url).searchParams;
    const isManager = isAcademyManager(caller) && params.get('scope') !== 'coach';
    // The manager self-join below is the one write this GET makes. Never while an admin is
    // viewing as someone (it would add THEM to every thread), and not when a client asks for
    // a pure read (`?join=0`: dev surface, native first integration).
    const mayJoin = isManager && !caller.viewingAsBy && params.get('join') !== '0';

    const supabase = createServerClient();
    const { data: rows, error } = await supabase
      .from('athletes')
      .select('id, name, is_academy, approved, status, academy_coach_id, avatar_url, gender')
      .eq('coach_id', COACH_ID);
    if (error) {
      // The pairing column arrives with migration 077. Without it there is no
      // mentor→trainee link to scope on, so there is no inbox — which is a real
      // empty state and not an error the manager can do anything about.
      // Shaped like a real empty inbox, not a stub with nulls in it: the component
      // reads `counts` for its header, so a `counts: null` here would trade a
      // missing column for a crash.
      return NextResponse.json({ ...buildInbox([]), scope: 'academy', unmigrated: true });
    }

    // Every coach of a shared trainee has the thread in their inbox.
    const academyRows = (rows || []).filter(isRosterTrainee);
    const coachMap = isManager ? null : await coachIdsByTrainee(supabase, undefined, academyRows, { orThrow: true });
    // And those of a coach this one covers for today, marked `covering`.
    const covered = await coveredTrainees(supabase, caller.athleteId);
    // Of those, only what was written since the first day of it: the last words, who waits, and every count.
    const coverFrom = (id: string) => { const c = isAcademyManager(caller) ? undefined : covered.get(id); return c ? coverStart(c) : null; };
    const snapshotOf = (id: string, name: string, messages: ThreadMessageRef[], unread: number): ThreadSnapshot => {
      const from = coverFrom(id);
      if (from === null) return snapshotFromMessages(id, name, messages, unread);
      return { ...snapshotFromMessages(id, name, messages.filter(m => openFrom(from, m.created_at)), 0), coverFrom: new Date(from).toISOString() };
    };
    const roster = academyRows.filter(a => !coachMap || coachesTrainee(coachMap, a.id, caller.athleteId) || covered.has(a.id));
    // The coach pairs for the rows are read now, alongside the chat service, not after it.
    const pairsRead = coachMap ? Promise.resolve(coachMap) : coachIdsByTrainee(supabase, undefined, academyRows);

    if (roster.length === 0) {
      return NextResponse.json({ ...buildInbox([]), scope: isManager ? 'academy' : 'coach' });
    }

    // Everyone starts as a thread nobody has used. That is the truthful default: a
    // trainee whose channel does not exist yet has had nothing said to them, which
    // this screen exists to surface — so a missing channel must show up as `silent`
    // and not vanish from the list.
    const byId = new Map<string, ThreadSnapshot>(
      roster.map(a => [a.id, snapshotOf(a.id, a.name || a.id, [], 0)]),
    );
    const channelToAthlete = new Map(roster.map(a => [academyChannelId(a.id), a.id]));
    // The chat list's ✓✓: has the trainee read past the newest message.
    const seen = new Map<string, boolean>();
    // Read by the trainee, and not only the time they were added at (lib/academy/thread-ticks.ts).
    const didRead = new Set<string>();

    let streamError: string | null = null;
    try {
      const stream = getStreamServerClient();
      const ids = [...channelToAthlete.keys()];
      // Queried AS THE CALLER, which is what makes the unread counts theirs: the
      // manager's unread and the coach's unread on the same thread are different
      // numbers, and a shared one would be wrong for both.
      const asUser = caller.athleteId ?? undefined;

      const joining: Array<{ addMembers: (ids: string[]) => Promise<unknown> }> = [];

      for (let i = 0; i < ids.length; i += CHANNEL_PAGE) {
        const page = ids.slice(i, i + CHANNEL_PAGE);
        const channels = await stream.queryChannels(
          { type: CHANNEL_TYPE, id: { $in: page } },
          [{ last_message_at: -1 }],
          { limit: CHANNEL_PAGE, message_limit: MESSAGE_WINDOW, state: true, ...(asUser ? { user_id: asUser } : {}) },
        );

        for (const ch of channels) {
          const athleteId = ch.id ? channelToAthlete.get(ch.id) : undefined;
          if (!athleteId) continue;
          const base = byId.get(athleteId);
          if (!base) continue;

          // A manager who is not yet a member of this thread (created before the
          // manager seat included academy managers, or before they got the role)
          // joins it here, so from the next read on their unread count is theirs and
          // new messages reach them. Idempotent and best-effort: a failure only means
          // this read shows no unread for that row.
          if (mayJoin && asUser && !(ch.state?.members && asUser in ch.state.members)) {
            joining.push(ch);
          }

          let unread = 0;
          try {
            unread = ch.countUnread();
          } catch {
            // An unread count is a nice-to-have; who is owed a reply is not. Never
            // let this drop a row, because `unread` is the weakest band anyway.
            unread = 0;
          }

          const snap = snapshotOf(athleteId, base.name, ch.state.messages ?? [], unread);
          byId.set(athleteId, snap);
          const lastRead = ch.state?.read?.[athleteId]?.last_read;
          if (ch.state && readAtOf(ch.state as unknown as ThreadReads, athleteId) !== null) didRead.add(athleteId);
          if (snap.lastAt && lastRead) seen.set(athleteId, new Date(lastRead).getTime() >= Date.parse(snap.lastAt));
        }
      }

      if (joining.length && asUser) {
        try {
          await upsertStreamUsersFromAthletes(stream, supabase, [asUser]);
          await Promise.all(joining.map((ch) => ch.addMembers([asUser]).catch(() => null)));
        } catch (joinError) {
          console.error('GET /api/academy/threads/inbox — manager join failed:', errorCode(joinError));
        }
      }
    } catch (err: unknown) {
      // A Stream outage must not blank the screen. Every trainee is already seeded
      // as an unused thread, so the list still names the whole roster in a
      // defensible order — it just cannot tell you who wrote last. Reported so the
      // UI can say that rather than quietly implying nobody has ever written.
      streamError = String(err);
      console.error('GET /api/academy/threads/inbox — Stream unavailable:', errorCode(err));
    }

    // Each row names the trainee's coaches too, so the list can show the pair — the trainee
    // in purple, the coach in green (academy-dash.html). Read-only, a display field.
    const pairs = await pairsRead;
    const nameOf = new Map((rows || []).map(a => [a.id, a.name || '']));
    const avatarOf = new Map((rows || []).map(a => [a.id, (a as { avatar_url?: string | null }).avatar_url ?? null]));
    const viewer = (rows || []).find(a => a.id === caller.athleteId) as { gender?: string | null } | undefined;
    let viewerGender = viewer?.gender ?? null;
    if (!viewer && caller.athleteId) {
      const { data: me } = await supabase.from('athletes').select('gender').eq('id', caller.athleteId).maybeSingle();
      viewerGender = (me as { gender?: string | null } | null)?.gender ?? null;
    }
    const inbox = buildInbox([...byId.values()]);
    const isMine = (id: string) => !!caller.athleteId && coachesOf(pairs, id).includes(caller.athleteId);
    const showsRead = await rowsThatShowRead(supabase, caller, roster.filter(a => isMine(a.id)).map(a => ({ id: a.id, coaches: coachesOf(pairs, a.id) })));
    // The switch is off: every row as it was, but for whoever turned read receipts off (or when that could not be read).
    const shown = showsRead ?? await readersShownTo(supabase, caller.athleteId, [...seen].filter(([, read]) => read).map(([id]) => id));
    return NextResponse.json({
      ...inbox,
      rows: inbox.rows.map(r => ({
        ...r,
        coachNames: coachesOf(pairs, r.athleteId).map(id => nameOf.get(id) || '').filter(Boolean),
        // The chat list (lib/academy/chat-list.ts): "שלי", ✓✓, the photo.
        mine: isMine(r.athleteId),
        // From when (ISO) and to which day, the last one included: `coverStart`, `coversOn`.
        ...(covered.has(r.athleteId) ? { covering: true, coverFrom: new Date(coverStart(covered.get(r.athleteId)!)).toISOString(), coverTo: covered.get(r.athleteId)!.to } : {}),
        seenByTrainee: (seen.get(r.athleteId) ?? false) && shown.has(r.athleteId) && (!showsRead || didRead.has(r.athleteId)),
        avatarUrl: avatarOf.get(r.athleteId) ?? null,
      })),
      viewerId: caller.athleteId,
      viewerGender,
      scope: isManager ? 'academy' : 'coach',
      ...(streamError ? { degraded: true } : {}),
    });
  } catch (err: unknown) {
    console.error('GET /api/academy/threads/inbox error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
