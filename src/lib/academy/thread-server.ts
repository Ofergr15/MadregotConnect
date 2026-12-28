import type { StreamChat } from 'stream-chat';
import type { SupabaseClient } from '@supabase/supabase-js';
import { CHANNEL_TYPE, upsertStreamUsersFromAthletes } from '@/lib/stream/server';
import {
  ACADEMY_FEEDBACK_VERSION,
  academyChannelId,
  type AcademyFeedbackAttachment,
} from './thread';
import { coachIdsOf } from './trainee-coaches';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { errorCode } from '@/lib/errors/swallowed';
import type { TraineeFeedback } from '@/components/academy/FeedbackCard';

// ── The academy thread, server side ─────────────────────────────────────────
//
// Everything that talks to Stream. Kept out of `thread.ts` so the ranking module
// stays pure and importable by the audit harness and by tests — the split is load-
// bearing, not tidiness.

/**
 * A roster read for a membership diff: the ids, and whether every read behind them succeeded.
 * Only a complete roster may drive a removal — a failed read (timeout, 5xx) reads as "nobody" and
 * diffing against it ejects staff (Q29-2). A source whose table or column doesn't exist yet
 * (42P01 / 42703, a migration not pasted) is complete and empty: it holds nobody, for certain.
 */
export interface Roster { ids: string[]; complete: boolean }

type Read = () => PromiseLike<{ data: unknown; error: unknown }>;

/** Run roster reads; ids from every read that answered, complete unless one failed for a reason other than missing schema. */
export async function readRoster(reads: Read[]): Promise<Roster & { errors: unknown[] }> {
  const ids = new Set<string>();
  const errors: unknown[] = [];
  await Promise.all(reads.map(async (q) => {
    try {
      const { data, error } = await q();
      if (error) throw error;
      for (const r of (data || []) as Array<{ id: string }>) if (r?.id) ids.add(r.id);
    } catch (err) {
      if (!isSchemaMissing(err)) errors.push(err);
    }
  }));
  return { ids: [...ids], complete: errors.length === 0, errors };
}

function errText(err: unknown): string {
  return String((err as { message?: unknown } | null)?.message ?? err);
}

/**
 * The academy's managers, by the same definition `isAcademyManager` gates on
 * (pairing-server.ts): everyone holding `academy_manager` (in `extra_roles`, migration
 * 127 — never an account's primary role, see lib/auth/roles.ts) and every super user
 * (Ofer, 2026-10-19: he sees the whole academy the way Eldar does). Admins are added
 * by `academyManagerSeatIds`. A database without 127 or 084 is simply nobody from that
 * source; any other error is nobody too, unless `strict` (then it throws).
 */
export async function academyManagerAthleteIds(supabase: SupabaseClient, opts: { strict?: boolean } = {}): Promise<string[]> {
  const r = await readRoster([
    () => supabase.from('athletes').select('id').contains('extra_roles', ['academy_manager']),
    () => supabase.from('athletes').select('id').eq('is_super_user', true),
  ]);
  if (opts.strict && !r.complete) throw new Error(`academy managers read failed: ${r.errors.map(errText).join('; ')}`);
  return r.ids;
}

/** The manager seat (every admin and every academy manager), with whether every read succeeded. */
export async function academyManagerSeatRoster(supabase: SupabaseClient): Promise<Roster & { errors: unknown[] }> {
  return readRoster([
    () => supabase.from('athletes').select('id').eq('role', 'admin'),
    () => supabase.from('athletes').select('id').contains('extra_roles', ['academy_manager']),
    () => supabase.from('athletes').select('id').eq('is_super_user', true),
  ]);
}

/** The manager seat: every admin and every academy manager. `strict` throws when a read failed. */
export async function academyManagerSeatIds(supabase: SupabaseClient, opts: { strict?: boolean } = {}): Promise<string[]> {
  const r = await academyManagerSeatRoster(supabase);
  if (opts.strict && !r.complete) throw new Error(`manager seat read failed: ${r.errors.map(errText).join('; ')}`);
  return r.ids;
}

/**
 * Who sits in a trainee's thread.
 *
 * Three seats: the trainee, every coach of theirs, and the manager seat — every
 * admin, every academy manager and every super user (Ofer, 2026-10-19: the managers
 * have authority over the whole academy and must see every conversation as it
 * happens, not only the ones they happened to open). A manager who is also a trainee
 * is simply the trainee in their own thread — one membership, and `seatFor` names
 * the trainee first.
 *
 * The AI coach is deliberately NOT a member. The run chats include it because a run
 * is a thing to analyse; this thread is the human relationship the club currently
 * conducts over WhatsApp, and adding a bot to it changes what it is.
 */
export async function academyThreadMembers(
  supabase: SupabaseClient,
  athleteId: string,
): Promise<string[]> {
  return (await academyThreadRoster(supabase, athleteId)).ids;
}

/** `academyThreadMembers`, plus whether the reads that decide removal (trainee row, their coaches, manager seat) all succeeded. */
export async function academyThreadRoster(
  supabase: SupabaseClient,
  athleteId: string,
): Promise<Roster> {
  const members = new Set<string>([athleteId]);

  const { data: trainee, error: traineeErr } = await supabase
    .from('athletes')
    .select('academy_coach_id')
    .eq('id', athleteId)
    .maybeSingle();
  // EVERY coach of the trainee (migration 135): one shared conversation for the
  // trainee and all their coaches, who are equal in it.
  // Not all read: the ones that are known sit in it, and nobody is taken out over it.
  const legacy: string | null = trainee?.academy_coach_id ?? null;
  let coachesOk = true;
  const coaches = await coachIdsOf(supabase, athleteId, legacy, { orThrow: true }).catch(() => { coachesOk = false; return legacy ? [legacy] : []; });
  for (const c of coaches) members.add(c);

  // `academy_coach_id` points at athletes.id, unlike run-chat's `coach_id` which
  // points at coaches.id and needs resolving across two identity spaces by email.
  // One less place for those to disagree.
  const seat = await academyManagerSeatRoster(supabase);
  for (const id of seat.ids) members.add(id);

  const traineeOk = !traineeErr || isSchemaMissing(traineeErr);
  return { ids: [...members].filter(Boolean), complete: traineeOk && coachesOk && seat.complete };
}

/** Stream's "there is no such channel" (code 16, DoesNotExistError): a definite no, so nothing was posted. */
export function isMissingThread(err: unknown): boolean {
  if ((err as { code?: unknown } | null)?.code === 16) return true;
  return /does(n't| not) exist|can't find channel/i.test(errText(err));
}

/**
 * Find-or-create the trainee's thread, and make sure everyone who belongs is in it.
 *
 * Idempotent, and called on every open rather than once at signup: membership
 * changes when the manager reassigns a mentor, and a thread whose membership was
 * frozen at creation would leave the new mentor unable to read the history they
 * just inherited.
 */
export async function ensureAcademyThread(
  stream: StreamChat,
  supabase: SupabaseClient,
  athleteId: string,
  openedByStreamId?: string | null,
) {
  const roster = await academyThreadRoster(supabase, athleteId);
  const members = [...roster.ids];
  if (openedByStreamId) members.push(openedByStreamId);

  // Names and avatars, so the transcript shows people and not initials.
  const gone = await upsertStreamUsersFromAthletes(stream, supabase, members);
  // A removed trainee keeps their thread for staff, and is not put back in it.
  const unique = [...new Set(members)].filter((m) => !gone?.includes(m));

  const id = academyChannelId(athleteId);
  const channel = stream.channel(CHANNEL_TYPE, id, {
    members: unique,
    created_by_id: openedByStreamId || unique[0],
  } as Record<string, unknown>);

  try {
    await channel.create();
  } catch {
    // Already exists. The addMembers below is what actually matters on this path.
  }
  try {
    await channel.addMembers(unique);
  } catch {
    // Existing members are harmless; a real failure surfaces on the caller's watch.
  }

  return { channel, channelId: id, cid: `${CHANNEL_TYPE}:${id}`, members: unique, complete: roster.complete };
}

/**
 * After the manager changes a trainee's coaches: the coaches added join the shared
 * thread (with its history — `ensureAcademyThread` adds everyone who belongs), and
 * the coaches removed leave it, unless they still belong in another seat (an admin
 * or academy manager stays as the manager). Throws on a Stream failure; the caller treats it as
 * best-effort, because the next open re-adds whoever belongs.
 */
export async function syncAcademyThreadCoaches(
  stream: StreamChat,
  supabase: SupabaseClient,
  athleteId: string,
  removed: string[],
): Promise<{ members: string[]; removed: string[] }> {
  const { channel, members, complete } = await ensureAcademyThread(stream, supabase, athleteId);
  // A removed coach who is also an admin or academy manager stays — and a failed manager-seat
  // read can't tell us whether they are, so nobody leaves on it (the next sync retries).
  if (!complete) {
    console.warn('academy thread: roster incomplete, skipping coach removal', athleteId);
    return { members, removed: [] };
  }
  const leaving = removed.filter((id) => id && !members.includes(id));
  if (leaving.length) await channel.removeMembers(leaving);
  return { members, removed: leaving };
}

/**
 * The trainee left the academy: their coaches leave the conversation, by the rule above (another seat stays, and an
 * incomplete roster takes nobody out). It opens nothing and adds nobody: no conversation yet is nothing to do.
 * Throws on a Stream failure.
 */
export async function leaveAcademyThread(stream: StreamChat, supabase: SupabaseClient, athleteId: string, coaches: string[]): Promise<void> {
  const roster = await academyThreadRoster(supabase, athleteId);
  if (!roster.complete) throw new Error('academy thread: roster incomplete, nobody was taken out');
  const leaving = coaches.filter((id) => id && !roster.ids.includes(id));
  if (!leaving.length) return;
  try {
    await stream.channel(CHANNEL_TYPE, academyChannelId(athleteId)).removeMembers(leaving);
  } catch (err) {
    if (!isMissingThread(err)) throw err;
  }
}

/**
 * The id of the message carrying one review.
 *
 * DETERMINISTIC, and that is the whole trick. Saving feedback is an upsert — a
 * mentor may revise a review — and posting a fresh message each time would hand the
 * trainee two cards for one week and re-open the "which one is the real feedback"
 * question this design exists to close. A derived id means a revision EDITS the card
 * already in the thread, in place, with no column to store a message id in and so no
 * migration 104 for something this small.
 */
export function academyFeedbackMessageId(
  athleteId: string,
  workoutDate: string,
  activityId: string | null,
): string {
  const tail = activityId ? `-${activityId}` : '';
  return `acadfb-${athleteId}-${workoutDate}${tail}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

/**
 * Put the weekly review into the trainee's thread.
 *
 * NEVER throws. The review is already committed to Postgres by the time this runs,
 * and that row is the source of truth — the thread is delivery. A Stream outage must
 * not turn a saved review into a failed one for the mentor who just wrote it, so the
 * caller gets a boolean and decides what to say.
 */
export async function postAcademyFeedback(
  stream: StreamChat,
  supabase: SupabaseClient,
  {
    athleteId,
    authorStreamId,
    workoutDate,
    activityId,
    workoutName,
    feedback,
  }: {
    athleteId: string;
    authorStreamId: string;
    workoutDate: string;
    activityId: string | null;
    workoutName: string | null;
    feedback: TraineeFeedback;
  },
): Promise<{ posted: boolean; updated: boolean; error?: string }> {
  const attachment: AcademyFeedbackAttachment = {
    type: 'academy_feedback',
    version: ACADEMY_FEEDBACK_VERSION,
    workout_date: workoutDate,
    activity_id: activityId,
    workout_name: workoutName,
    feedback,
  };

  try {
    const { channel } = await ensureAcademyThread(stream, supabase, athleteId, authorStreamId);
    const id = academyFeedbackMessageId(athleteId, workoutDate, activityId);

    // The STRUCTURED feedback travels, not the rendered Hebrew, so the thread and the
    // activity page render one identical FeedbackCard from one payload.
    const payload = {
      id,
      // Empty text on purpose: the card IS the message. A text fallback would be a
      // second version of the review, which is the thing being avoided.
      text: '',
      user_id: authorStreamId,
      academy_feedback: attachment,
    } as Record<string, unknown>;

    try {
      await channel.sendMessage(payload as Record<string, unknown>);
      return { posted: true, updated: false };
    } catch {
      // Duplicate id — the mentor is revising. Edit the card that is already there.
      // Same shape and the same cast the plan-seed message uses in
      // `lib/run-chat/seed-chat.ts`: a custom top-level field is legal on the wire but
      // absent from Stream's generated message type.
      await stream.updateMessage(
        payload as unknown as Parameters<typeof stream.updateMessage>[0],
        authorStreamId,
      );
      return { posted: true, updated: true };
    }
  } catch (err: unknown) {
    console.error('postAcademyFeedback failed (review is saved; thread delivery is not):', errorCode(err));
    return { posted: false, updated: false, error: String(err) };
  }
}

/**
 * The id of the message carrying one test summary.
 *
 * Derived from the test for the same reason `academyFeedbackMessageId` is derived from the day:
 * a coach who fixes a sentence and sends again must EDIT what the trainee already has. Posting a
 * second message would leave two summaries of one test in the thread and make the trainee decide
 * which of them is current — a question only the coach can answer.
 */
export function academyTestSummaryMessageId(testId: string): string {
  return `acadtest-${testId}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

/**
 * Send the approved test summary to the trainee.
 *
 * ── PLAIN TEXT, AND NOT A CARD ────────────────────────────────────────────────────────────
 *
 * The opposite choice from `postAcademyFeedback`, on purpose. The weekly review is a structure —
 * tags and lap comments — that two screens must render identically, so it travels structured. A
 * test summary is PROSE the coach wrote himself; the words are the artefact. Carrying it as an
 * attachment with empty text would also make it invisible: `toThreadMessages` drops messages with
 * neither text nor a known card, so an unrecognised attachment type reads to the trainee as
 * nothing at all. The thresholds are not in here either — they reach the trainee as the paces in
 * their plan, which is where a number they are meant to run is useful.
 *
 * NEVER throws, same contract as the review: the analysis is already committed and signed, and
 * the caller decides what to tell the coach about delivery.
 */
export async function postAcademyTestSummary(
  stream: StreamChat,
  supabase: SupabaseClient,
  {
    athleteId,
    authorStreamId,
    testId,
    summary,
  }: {
    athleteId: string;
    authorStreamId: string;
    testId: string;
    summary: string;
  },
): Promise<{ posted: boolean; updated: boolean; error?: string }> {
  const text = summary.trim();
  // An empty summary is not a message. Refused here as well as at the route, because "sent" with
  // nothing in it is the one delivery state that would be worse than not sending.
  if (!text) return { posted: false, updated: false, error: 'empty summary' };

  try {
    const { channel } = await ensureAcademyThread(stream, supabase, athleteId, authorStreamId);
    const payload = {
      id: academyTestSummaryMessageId(testId),
      text,
      user_id: authorStreamId,
    } as Record<string, unknown>;

    try {
      await channel.sendMessage(payload);
      return { posted: true, updated: false };
    } catch {
      // Duplicate id — the coach is resending a corrected summary.
      await stream.updateMessage(
        payload as unknown as Parameters<typeof stream.updateMessage>[0],
        authorStreamId,
      );
      return { posted: true, updated: true };
    }
  } catch (err: unknown) {
    console.error('postAcademyTestSummary failed (analysis is saved; delivery is not):', errorCode(err));
    return { posted: false, updated: false, error: String(err) };
  }
}

/**
 * The id of the message announcing one day's workout to the trainee. Derived from the
 * trainee and the date, like the review's: a coach who fixes the day and sends again EDITS
 * the line already in the thread instead of adding a second one for the same day.
 */
export function academyDayWorkoutMessageId(athleteId: string, date: string): string {
  return `acadday-${athleteId}-${date}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

/**
 * "📅 ג׳ 20.10 · 5 × 1 ק״מ — נשלח לשעון" in the trainee's thread, tied to that day
 * (`workout_date`, so the workout's own conversation shows it). Plain text, like the test
 * summary: a line the trainee reads and can answer, not a structure two screens render.
 *
 * `onlyUpdate` (a quiet send): no thread is opened and no line is added; the line this day already has is edited.
 *
 * NEVER throws: the plan row and the watch are the delivery; the thread is the courtesy.
 */
export async function postAcademyDayWorkout(
  stream: StreamChat,
  supabase: SupabaseClient,
  { athleteId, authorStreamId, date, text, onlyUpdate = false }: { athleteId: string; authorStreamId: string; date: string; text: string; onlyUpdate?: boolean },
): Promise<{ posted: boolean; updated: boolean; error?: string }> {
  try {
    const payload = { id: academyDayWorkoutMessageId(athleteId, date), text, user_id: authorStreamId, workout_date: date } as Record<string, unknown>;
    if (onlyUpdate) {
      try {
        await stream.updateMessage(payload as unknown as Parameters<typeof stream.updateMessage>[0], authorStreamId);
        return { posted: true, updated: true };
      } catch {
        return { posted: false, updated: false };   // no line for this day yet: nothing to correct
      }
    }
    const { channel } = await ensureAcademyThread(stream, supabase, athleteId, authorStreamId);
    try {
      await channel.sendMessage(payload);
      return { posted: true, updated: false };
    } catch {
      // Duplicate id — the coach resent the day. Edit the line that is already there.
      await stream.updateMessage(payload as unknown as Parameters<typeof stream.updateMessage>[0], authorStreamId);
      return { posted: true, updated: true };
    }
  } catch (err: unknown) {
    console.error('postAcademyDayWorkout failed (the day is saved; the thread line is not):', errorCode(err));
    return { posted: false, updated: false, error: String(err) };
  }
}

/** How long the home waits on Stream for the red dot before drawing without it. */
const UNREAD_TIMEOUT_MS = 1500;

/**
 * Unread messages in a trainee's own thread, counted AS the trainee — the red dot
 * on the coach's avatar on their academy home.
 *
 * Best-effort by design: zero on any failure, on a channel that does not exist yet,
 * and on a Stream that takes longer than `UNREAD_TIMEOUT_MS`. A missing dot is a
 * small loss; a home screen held hostage by a chat provider is not.
 */
export async function traineeUnreadCount(stream: StreamChat, athleteId: string): Promise<number> {
  const count = stream
    .queryChannels(
      { type: CHANNEL_TYPE, id: { $in: [academyChannelId(athleteId)] } },
      [{ last_message_at: -1 }],
      // The unread count is read off the channel's own state, so it needs some
      // messages loaded; 30 is more than the dot ever has to say.
      { limit: 1, message_limit: 30, state: true, user_id: athleteId },
    )
    .then((channels) => {
      const ch = channels[0];
      if (!ch) return 0;
      try { return ch.countUnread(); } catch { return 0; }
    })
    .catch(() => 0);
  const timeout = new Promise<number>((resolve) => setTimeout(() => resolve(0), UNREAD_TIMEOUT_MS));
  return Promise.race([count, timeout]);
}
