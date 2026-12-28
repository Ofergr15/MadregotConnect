import type { SupabaseClient } from '@supabase/supabase-js';
import { coverersOf, type CoverTo } from '@/lib/academy/coach-cover-server';
import { coachIdsOf } from '@/lib/academy/trainee-coaches';
import { staffAthleteScope } from '@/lib/academy/staff-scope';
import { heldRoles, holdsStaffRole } from '@/lib/auth/roles';
import { isSuperUser } from '@/lib/constants';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { feedbackAnswerCopy } from '@/lib/notifications/copy';
import { feedbackRecipients } from '@/lib/notifications/feedback-recipients';
import { sendNotification } from '@/lib/notifications/send';

// A runner answered in their workout-feedback thread: which coach hears it.
//
//   1. the coach who wrote the last reply there — a thread message, or the staff tool's
//      one-line `coach_reply` — while they are active and may still read this runner's feedback;
//   2. otherwise the runner's own coaches: an academy trainee's linked coaches (not the
//      managers), a club runner's club coaches (feedbackRecipients);
//   3. otherwise nobody. Nobody either when no coach has replied yet: that is the runner adding
//      to their own report, which has its own alert (POST /api/workout-feedback).
//
// The triage list and its waiting count read the thread itself, so they do not depend on this.

type Db = SupabaseClient;

/** Several answers inside this are one notification. */
export const ANSWER_BURST_MS = 10 * 60 * 1000;

interface StaffRow { id: string; email?: string | null; status?: string | null; role?: string | null; extra_roles?: unknown; is_super_user?: boolean | null }

/** Active staff who may read this runner's feedback today — the scope the feedback routes use, and whoever covers for the runner's coach. */
async function mayHear(db: Db, coach: StaffRow, runnerId: string, covers: CoverTo): Promise<boolean> {
  if (coach.id === runnerId || (coach.status ?? 'active') !== 'active') return false;
  const roles = heldRoles(coach.role, coach.extra_roles);
  const superUser = coach.is_super_user === true || isSuperUser(coach.email);
  if (!superUser && !holdsStaffRole(roles)) return false;
  // Not known whether they may: the runner's own coaches hear it instead, and the answer is not lost.
  const scope = await staffAthleteScope(db, { isSuperUser: superUser, athleteId: coach.id, role: coach.role, roles })
    .catch((err: unknown) => { noteSwallowed('answer-notify: scope', err); return new Set<string>(); });
  return !scope || scope.has(runnerId) || covers.has(coach.id);
}

async function staffRows(db: Db, column: 'id' | 'email', values: string[]): Promise<StaffRow[]> {
  if (!values.length) return [];
  const read = (cols: string) => db.from('athletes').select(cols).in(column, values);
  let res = await read('id, email, status, role, extra_roles, is_super_user');
  // An older database without those columns: the primary role decides.
  if (res.error) res = await read('id, email, status, role');
  if (res.error) throw res.error;
  return (res.data || []) as unknown as StaffRow[];
}

/** Who hears the answer, and when the reply it answers was written. */
export async function answerRecipients(
  db: Db,
  a: { feedbackId: string; runnerId: string },
): Promise<{ ids: string[]; repliedAt: string | null; /** Who of them hears only by a cover, to which day. */ coverTo?: CoverTo }> {
  const [thread, single] = await Promise.all([
    db.from('workout_feedback_messages').select('sender_athlete_id, created_at')
      .eq('feedback_id', a.feedbackId).neq('sender_athlete_id', a.runnerId)
      .order('created_at', { ascending: false }).limit(1),
    db.from('workout_feedback').select('coach_reply, coach_reply_at, coach_reply_by').eq('id', a.feedbackId).maybeSingle(),
  ]);
  if (thread.error) throw thread.error;
  const message = (thread.data as Array<{ sender_athlete_id: string; created_at: string }> | null)?.[0];
  // `coach_reply_at` with no text is "handled without a message": not a reply. (No column before 036: no reply.)
  const reply = single.data as { coach_reply?: string | null; coach_reply_at?: string | null; coach_reply_by?: string | null } | null;
  const replyAt = reply?.coach_reply ? reply.coach_reply_at ?? null : null;
  const fromReply = !!replyAt && (!message || Date.parse(replyAt) > Date.parse(message.created_at));
  const repliedAt = fromReply ? replyAt : message?.created_at ?? null;
  if (!repliedAt) return { ids: [], repliedAt: null };

  const author = fromReply
    ? await staffRows(db, 'email', reply?.coach_reply_by ? [reply.coach_reply_by] : [])
    : await staffRows(db, 'id', [message!.sender_athlete_id]);
  const covers = await coverersOf(db, a.runnerId);
  const found = (ids: string[]) => ({ ids, repliedAt, ...(ids.some((id) => covers.has(id)) ? { coverTo: covers } : {}) });
  for (const row of author) if (await mayHear(db, row, a.runnerId, covers)) return found([row.id]);

  const own = await feedbackRecipients(db, a.runnerId);
  const ownIds = own.academy ? [...new Set([...await coachIdsOf(db, a.runnerId), ...covers.keys()])] : own.ids;
  const ids: string[] = [];
  for (const row of await staffRows(db, 'id', ownIds)) if (await mayHear(db, row, a.runnerId, covers)) ids.push(row.id);
  return found(ids);
}

/** Best-effort: never throws, and nothing it records carries the runner's words. */
export async function notifyCoachOfAnswer(db: Db, a: { feedbackId: string; runnerId: string; /** A repeat of an answer saved then (lib/notifications/once.ts). */ firstAt?: string | null }): Promise<void> {
  try {
    const { ids, repliedAt, coverTo } = await answerRecipients(db, a);
    if (!ids.length || !repliedAt) return;
    const saved = a.firstAt ? Date.parse(a.firstAt) : Date.now();
    // The coach wrote after the answer that is sent again: they have the conversation.
    if (a.firstAt && Date.parse(repliedAt) > saved) return;
    const { data } = await db.from('athletes').select('name, avatar_url').eq('id', a.runnerId).maybeSingle();
    const runner = data as { name?: string | null; avatar_url?: string | null } | null;
    await sendNotification('feedback_answer', ids, {
      url: `/dashboard/workout-feedback?feedback=${encodeURIComponent(a.feedbackId)}`,
      tag: `feedback-answer-${a.feedbackId}`,
      actorAthleteId: a.runnerId,
      ...(coverTo ? { coverTo } : {}),
      icon: runner?.avatar_url?.trim() || undefined,
      copy: (locale) => feedbackAnswerCopy(locale, { athleteName: runner?.name }),
      objectId: a.feedbackId,
      // A burst ends when the coach replies: the answer to a new reply is news again.
      // A repeat is asked about as of when it was saved: told then, or since, is told.
      dedupWindowMs: Math.max(1, Date.now() - saved + Math.min(ANSWER_BURST_MS, saved - Date.parse(repliedAt))),
    });
  } catch (err) {
    noteSwallowed('feedback.answerNotify', err);
  }
}
