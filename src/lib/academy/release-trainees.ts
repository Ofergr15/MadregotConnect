import type { SupabaseClient } from '@supabase/supabase-js';
import { notifyAthlete } from '@/lib/push';
import { academyCoachRoleRemovedCopy } from '@/lib/notifications/copy';
import { academyManagerIds } from '@/lib/notifications/staff';
import { errorCode } from '@/lib/errors/swallowed';
import { removePairCoach } from './add-coaches-server';
import { traineeIdsOfCoach } from './trainee-coaches';

/**
 * Somebody stopped being an academy coach, or leaves the club: every trainee paired with them loses them, so no
 * trainee is left "coached" by an account that can no longer open their plan. A trainee with another coach keeps that
 * one; one with nobody left lands in the manager's unassigned list. The managers are told how many were released now
 * and how many of those need a coach. `kept` = the trainees that could not be released: the role change is then taken
 * back, or the person stays in the club, so the push does not say that the coach has left.
 *
 * The roles screen calls it right after the role is saved, so a later step that fails can't leave them behind. Only
 * this coach's own link goes (`removePairCoach`): a coach given to the trainee meanwhile stays. `held` is who they had
 * before, for when asking again fails.
 */
export async function releaseTrainees(
  supabase: SupabaseClient,
  /** `name` left out: read here, once somebody was released. */
  coach: { id: string; name?: string | null },
  held: string[],
  actorAthleteId: string | null,
  reason: 'coach_role_removed' | 'coach_left_club',
): Promise<{ released: number; orphaned: number; kept: string[] }> {
  const kept: string[] = [];
  let released = 0;
  let orphaned = 0;
  for (const id of await traineeIdsOfCoach(supabase, coach.id, { orThrow: true }).catch(() => held)) {
    const r = await removePairCoach(id, coach.id, reason).catch(() => null);
    if (!r?.ok) { kept.push(id); continue; }
    if (r.unchanged) continue;
    released += 1;
    if (!r.after.length) orphaned += 1;
  }
  const stays = kept.length > 0;
  if (released) {
    try {
      const managers = (await academyManagerIds()).filter((m) => m !== coach.id);
      const name = (coach.name !== undefined ? coach.name
        : (await supabase.from('athletes').select('name').eq('id', coach.id).maybeSingle()).data?.name as string | null | undefined) || 'מישהו מצוות האימון';
      await Promise.all(managers.map((m) => notifyAthlete({
        athleteId: m,
        kind: 'academy_coach_role_removed',
        actorAthleteId,
        copy: (locale) => academyCoachRoleRemovedCopy(locale, { coach: name, count: released, orphaned, stays }),
        url: '/dashboard/academy',
        // Its own tag: the push of the save that finishes the rest must not take its place.
        tag: `academy-coach-removed-${coach.id}${stays ? '-part' : ''}`,
      }).catch(() => null)));
    } catch (err) {
      console.error('Trainees released: coach-removed push failed:', errorCode(err));
    }
  }
  return { released, orphaned, kept };
}

export const TRAINEES_NOT_RELEASED = 'לא הצלחנו לשחרר את כל המתאמנים של החשבון הזה, ולכן הוא נשאר במועדון. אפשר לנסות שוב.';

/**
 * F-02: somebody is about to leave the club (removed or deleted). The people they coach go first, and all of them: when
 * they can't be read, or one of them can't be released, this answers a refusal and the caller changes nothing. Trying
 * again releases the rest. null = go on; nearly always, because nearly nobody coaches.
 *
 * Before the removal, unlike the roles screen: a role can be put back, a deleted row or a dropped login can't.
 */
export async function releaseBeforeLeaving(
  supabase: SupabaseClient,
  coach: { id: string; name?: string | null },
  actorAthleteId: string | null,
): Promise<{ error: string; code: 'trainees_not_released' } | null> {
  const refusal = { error: TRAINEES_NOT_RELEASED, code: 'trainees_not_released' as const };
  const held = await traineeIdsOfCoach(supabase, coach.id, { orThrow: true }).catch((err: unknown) => {
    console.error(`Leaving the club: the trainees of ${coach.id} were not read:`, errorCode(err));
    return null;
  });
  if (!held) return refusal;
  if (!held.length) return null;
  const { kept } = await releaseTrainees(supabase, coach, held, actorAthleteId, 'coach_left_club');
  if (kept.length) console.error(`Leaving the club: trainees of ${coach.id} not released:`, kept);
  return kept.length ? refusal : null;
}
