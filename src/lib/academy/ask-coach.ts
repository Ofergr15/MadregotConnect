// ── "שאל את המאמן": who hears a trainee's question (T119) ──────────────────
//
// A trainee writing in their own academy thread used to reach their coaches and the
// academy managers (admins as the last resort). Behind `ask_coach_leader_routing`
// (default off) it ALSO reaches the leader of that trainee's own pack, and the staff
// side becomes configurable through notification_routing (kind `ask_coach`):
//
//   staff   = the trainee's coaches ∪ (recipientsForKind('ask_coach') ?? the managers)
//   leaders = pack_leaders of the trainee's group_id — THAT pack only
//
// A `null` routing answer (no rows yet / table unreadable) keeps exactly today's
// staff set. The trainee's own coaches are always on it: the question was asked of them.
//
// A leader is a runner, not staff (lib/packs/leader-safe.ts). They get a nudge that
// names the trainee and NOTHING of what was written — a question to a coach can be
// about pain — and they cannot open the thread (GET /api/academy/threads/messages is
// still trainee / coach / manager only).

import type { SupabaseClient } from '@supabase/supabase-js';
import { recipientsForKind } from '@/lib/notifications/routing';
import { packLeaderIds } from '@/lib/packs/server';

/** The routing key (notification_routing.kind) and the push kind of the staff copy. */
export const ASK_COACH_KIND = 'ask_coach';
/** The push kind a pack leader gets — its own, so prefs and the inbox can tell them apart. */
export const ASK_COACH_LEADER_KIND = 'ask_coach_leader';

export interface AskCoachRecipients {
  /** Staff: get the message text, land on the thread. */
  staff: string[];
  /** Pack leaders of the trainee's pack: a nudge without the text. */
  leaders: string[];
}

/**
 * Pure: assemble the two lists. `routed` is recipientsForKind's answer (null = unconfigured).
 * Nobody is on both lists, and the trainee is on neither.
 */
export function splitAskCoachRecipients(p: {
  traineeId: string;
  coachIds: string[];
  managerIds: string[];
  routed: string[] | null;
  leaderIds: string[];
}): AskCoachRecipients {
  const staff = new Set<string>([...p.coachIds, ...(p.routed ?? p.managerIds)]);
  staff.delete(p.traineeId);
  const leaders = [...new Set(p.leaderIds)].filter((id) => id !== p.traineeId && !staff.has(id));
  return { staff: [...staff], leaders };
}

/** The trainee's pack leaders: pack_leaders rows for their own group_id, and no other pack's. */
export async function traineePackLeaderIds(db: SupabaseClient, traineeId: string): Promise<string[]> {
  const { data, error } = await db.from('athletes').select('group_id').eq('id', traineeId).maybeSingle();
  const groupId = (data as { group_id?: string | null } | null)?.group_id ?? null;
  if (error || !groupId) return [];
  return packLeaderIds(db, groupId);
}

/** The routed staff set (null = unconfigured) and the trainee's pack leaders, read together. */
export async function askCoachRecipients(
  db: SupabaseClient,
  p: { traineeId: string; coachIds: string[]; managerIds: string[] },
): Promise<AskCoachRecipients> {
  const [routed, leaderIds] = await Promise.all([
    recipientsForKind(ASK_COACH_KIND, db),
    traineePackLeaderIds(db, p.traineeId).catch(() => [] as string[]),
  ]);
  return splitAskCoachRecipients({ ...p, routed, leaderIds });
}
