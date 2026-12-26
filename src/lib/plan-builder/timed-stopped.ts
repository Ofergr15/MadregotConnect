import type { SupabaseClient } from '@supabase/supabase-js';
import { academyTraineeUrl } from '@/lib/academy/deep-links';
import { isAcademyManager, loadPair } from '@/lib/academy/pairing-server';
import { heldRoles, holdsStaffRole } from '@/lib/auth/roles';
import { isSuperUser } from '@/lib/constants';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { isFeatureEnabled } from '@/lib/features/server';
import { planTimedStoppedCopy } from '@/lib/notifications/catalog';
import { sendNotification } from '@/lib/notifications/send';
import { PLAN_STAFF_URL, type VersionRow } from './server';

// A week, the club's or a trainee's, was timed for later, and somebody else saved a change in it first: it stays a draft and nothing goes
// out. The screen of whoever timed it said "timed", so they are told, once, and nobody else is (question 19).
// Three places stop such a week: the clock at its hour (WeekChanged), a save outside the builder
// (recordPublishedVersion), and another coach's save of the same draft (saveDraft).

/** The coach who timed it, while they are active staff who may open this week today: the club's is every staff member's, a trainee's by the rule of `requireTraineeAccess`. */
async function mayStillOpen(db: SupabaseClient, coachId: string, traineeId: string | null): Promise<boolean> {
  const { data, error } = await db.from('athletes').select('email, status, role, extra_roles, is_super_user').eq('id', coachId).maybeSingle();
  if (error) throw error;
  const coach = data as { email?: string | null; status?: string | null; role?: string | null; extra_roles?: unknown; is_super_user?: boolean | null } | null;
  if (!coach || (coach.status ?? 'active') !== 'active') return false;
  const roles = heldRoles(coach.role, coach.extra_roles);
  const superUser = coach.is_super_user === true || isSuperUser(coach.email);
  if (!superUser && !holdsStaffRole(roles)) return false;
  if (!traineeId) return true;
  // Once more when it was not read: no later run comes back to this week.
  let found = await loadPair(traineeId);
  if (!found.ok && found.reason === 'unread') found = await loadPair(traineeId);
  if (!found.ok || !found.pair.isAcademy) return false;
  return isAcademyManager({ isSuperUser: superUser, role: coach.role, roles }) || found.pair.academyCoachIds.includes(coachId);
}

/**
 * `v`: the week as it was while it still waited for its hour. `rest`: its `source` without who timed it. Taking that mark
 * off the row is the claim, and it comes before the send: a second run or save finds none, and a send that was cut is not
 * repeated. Answers what sends it, or null: the switch is off, they may not see the week any more, or it was told.
 */
export async function timedStoppedNotice(db: SupabaseClient, v: VersionRow, rest: object): Promise<(() => Promise<void>) | null> {
  const coachId = v.source?.timedBy, at = v.source?.timedFor, traineeId = v.athlete_id ?? null;
  // Another hour than the one they chose: somebody timed it again and it was not kept who.
  if (!coachId || !at || Date.parse(at) !== Date.parse(v.publish_at ?? '')) return null;
  if (!(await isFeatureEnabled('plan_timed_stopped_notice', coachId, db))) return null;
  if (!(await mayStillOpen(db, coachId, traineeId))) return null;
  const q = db.from('weekly_plan_versions').update({ source: rest }).eq('id', v.id).in('state', ['draft', 'scheduled']).eq('source->>timedFor', at);
  const rev = v.source?.rev;
  const { data, error } = await (rev ? q.eq('source->>rev', rev) : q.is('source->>rev', null)).select('id');
  if (error) noteSwallowed('plan-builder.timedStopped: claim', error);
  if (error || !data?.length) return null;
  return async () => {
    await sendNotification('plan_timed_stopped', [coachId], {
      url: traineeId ? academyTraineeUrl(traineeId) : `${PLAN_STAFF_URL}?week=${v.week_start}`,
      tag: `plan-timed-stopped-${v.id}`,
      copy: (locale) => planTimedStoppedCopy(locale, { week: v.week_start }),
    });
  };
}
