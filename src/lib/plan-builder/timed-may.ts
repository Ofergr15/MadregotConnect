import type { SupabaseClient } from '@supabase/supabase-js';
import { isAcademyManager, loadPair } from '@/lib/academy/pairing-server';
import { heldRoles, holdsStaffRole } from '@/lib/auth/roles';
import { isSuperUser } from '@/lib/constants';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { DEADLINE_FEATURE } from './deadline';
import { athletesForPush, type VersionRow } from './server';

// Item 145 (switch coach_plan_deadline): a trainee's week that was timed is looked at again when its hour comes, not only when it
// was saved. Who left the academy or was removed gets none, and neither does the trainee of a coach who is not theirs any more:
// it goes back to a draft, and the coach they have now sees it. "Their plan is kept outside" needs nothing here: every send to a
// watch asks for it by itself (lib/watch/monitor-only.ts).

/** 'unread' = not known now: it keeps its hour, and the next run asks again. */
export type StillGoes = 'yes' | 'no' | 'unread';

export async function timedStillGoes(db: SupabaseClient, v: VersionRow): Promise<StillGoes> {
  const who = v.athlete_id ?? null;
  if (!who || !(await clubSwitchOn(DEADLINE_FEATURE, db as Parameters<typeof clubSwitchOn>[1]))) return 'yes';
  try {
    const trainee = ((await athletesForPush(db as Parameters<typeof athletesForPush>[0], null, who)) as Array<{ is_academy?: boolean | null }>)[0];
    // A week of one's own is timed only for somebody in the academy (route-helpers.ts gate): not in it now = they left, a youth too.
    if (!trainee?.is_academy) return 'no';
    const by = v.source?.timedBy, at = v.source?.timedFor;
    // Timed by somebody who was not kept: only the trainee is looked at.
    if (!by || !at || Date.parse(at) !== Date.parse(v.publish_at ?? '')) return 'yes';
    return await stillTheirs(db, by, who);
  } catch (e) {
    noteSwallowed('plan-builder.timedStillGoes', e);
    return 'unread';
  }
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
