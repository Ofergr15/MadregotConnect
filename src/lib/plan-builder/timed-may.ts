import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isAcademyManager, loadPair } from '@/lib/academy/pairing-server';
import { heldRoles, holdsStaffRole } from '@/lib/auth/roles';
import { isSuperUser } from '@/lib/constants';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { createServerClient } from '@/lib/supabase/server';
import { youthAthleteIds } from '@/lib/youth/world';
import { DEADLINE_FEATURE } from './deadline';
import { athletesForPush, draftFor, type VersionRow } from './server';

// A trainee's week that was timed is looked at again when its hour comes, not only when it was saved. Who left the academy (removed,
// or the move into it was undone) gets none, with no switch. Item 145 (switch coach_plan_deadline) adds: neither does the trainee of
// a coach who is not theirs any more. It goes back to a draft, and the coach they have now sees it. "Their plan is kept outside" needs nothing here: every send to a
// watch asks for it by itself (lib/watch/monitor-only.ts).

/** 'left' = the trainee is not there any more; 'no' = whoever timed it is not their coach. 'unread' = not known now: it keeps its hour, and the next run asks again. */
export type StillGoes = 'yes' | 'left' | 'no' | 'unread';

export async function timedStillGoes(db: SupabaseClient, v: VersionRow): Promise<StillGoes> {
  const who = v.athlete_id ?? null;
  if (!who) return 'yes';
  try {
    const trainee = ((await athletesForPush(db as Parameters<typeof athletesForPush>[0], null, who)) as Array<{ is_academy?: boolean | null }>)[0];
    // A week of one's own is timed only for somebody in the academy (route-helpers.ts gate): not in it now = they left, a youth too.
    if (!trainee && await hasLeft(db, who)) return 'left';
    const on = await clubSwitchOn(DEADLINE_FEATURE, db as Parameters<typeof clubSwitchOn>[1]);
    // Not active, and did not leave (paused, invited): as it always was. Published with nobody to send it to, or with the switch a draft.
    if (!trainee) return on ? 'no' : 'yes';
    // Found and not in the academy = a youth (athletesForPush). Without the switch theirs goes as it always did.
    if (!trainee.is_academy) return on ? 'left' : 'yes';
    if (!on) return 'yes';
    const by = v.source?.timedBy, at = v.source?.timedFor;
    // Timed by somebody who was not kept: only the trainee is looked at.
    if (!by || !at || Date.parse(at) !== Date.parse(v.publish_at ?? '')) return 'yes';
    return await stillTheirs(db, by, who);
  } catch (e) {
    noteSwallowed('plan-builder.timedStillGoes', e);
    return 'unread';
  }
}

/** Who is not among the active: gone from the club, or out of the academy and not a youth. Any other status is not "left". Throws when not read. */
async function hasLeft(db: SupabaseClient, who: string): Promise<boolean> {
  const { data, error } = await db.from('athletes').select('status, is_academy').eq('id', who).maybeSingle();
  if (error) throw error;
  const row = data as { status?: string | null; is_academy?: boolean | null } | null;
  if (!row || row.status === 'removed' || row.status === 'disconnected') return true;
  if (row.is_academy) return false;
  const youth = await youthAthleteIds(db);
  if (youth.failed) throw new Error('youth-not-read');
  return !youth.ids.has(who);
}

/** Whoever timed it may still write this trainee's week: the rule of `requireTraineeAccess`. */
async function stillTheirs(db: SupabaseClient, by: string, who: string): Promise<StillGoes> {
  const { data, error } = await db.from('athletes').select('email, status, role, extra_roles, is_super_user').eq('id', by).maybeSingle();
  if (error) return 'unread';
  const coach = data as { email?: string | null; status?: string | null; role?: string | null; extra_roles?: unknown; is_super_user?: boolean | null } | null;
  if (!coach || (coach.status ?? 'active') !== 'active') return 'no';
  const roles = heldRoles(coach.role, coach.extra_roles);
  const superUser = coach.is_super_user === true || isSuperUser(coach.email);
  if (isAcademyManager({ isSuperUser: superUser, role: coach.role, roles })) return 'yes';
  if (!holdsStaffRole(roles)) return 'no';
  const found = await loadPair(who);
  if (!found.ok) return found.reason === 'not_found' ? 'no' : 'unread';
  if (found.pair.academyCoachIds.includes(by)) return 'yes';
  return found.pair.coachesUnread ? 'unread' : 'no';
}

/** The hour a week was timed for and did not go out at, because its trainee was not there. Null = no such thing, or it was saved or timed since. */
export const notSentAt = (draft: Pick<VersionRow, 'state' | 'source'> | null): string | null => (draft?.state === 'draft' ? draft.source?.left?.at ?? null : null);

/**
 * A week page that is refused because the trainee left: the same refusal, and `notSentAt`, the hour, when their timed week did not go out.
 * Only for who may open any trainee's week (the refusal is `not_academy`), or the coach who timed this very week. Nothing of the week is in it.
 */
export async function refusedWith(denied: Response, week: string, who: string | null, caller: { athleteId?: string | null; isStaff?: boolean; isSuperUser?: boolean } | null): Promise<Response> {
  if (!who || denied.status !== 403 || !caller?.athleteId || !(caller.isStaff || caller.isSuperUser)) return denied;
  try {
    const said = await denied.clone().json() as { code?: string };
    const draft = await draftFor(createServerClient(), week, who);
    const at = notSentAt(draft);
    if (!at || (said.code !== 'not_academy' && draft!.source!.left!.by !== caller.athleteId)) return denied;
    return NextResponse.json({ ...said, notSentAt: at }, { status: 403 });
  } catch (e) {
    noteSwallowed('plan-builder.notSentAt', e);
    return denied;
  }
}
