import { errorCode } from '@/lib/errors/swallowed';
import type { createServerClient } from '@/lib/supabase/server';
import { notifyAthlete } from '@/lib/push';
import { academyJoinedCopy, academyTraineeLeftCopy } from '@/lib/notifications/copy';
import { notifyRemoved } from './loop-notify';

/**
 * Somebody was let into the academy or taken out of it from the athlete screens
 * (PUT /api/athletes): the trainee is told, and so is each coach who loses them, as the
 * academy's bulk route tells them (manage-server runBulk). `leavingCoaches` is read BEFORE
 * the pairing ends. Best effort: the change is saved either way.
 */
export async function notifyMembershipChange(
  supabase: ReturnType<typeof createServerClient>,
  p: { athleteId: string; name: string; actorId: string | null; joined: boolean; leavingCoaches: string[] },
): Promise<void> {
  try {
    if (p.joined) {
      const me = p.actorId && p.actorId !== p.athleteId
        ? await supabase.from('athletes').select('name').eq('id', p.actorId).maybeSingle()
        : null;
      const by = (me?.data as { name?: string | null } | null)?.name || null;
      await notifyAthlete({
        athleteId: p.athleteId, kind: 'academy_joined', actorAthleteId: p.actorId,
        copy: (locale) => academyJoinedCopy(locale, { by }), url: '/dashboard/academy', tag: 'academy-coach',
      });
      return;
    }
    await Promise.allSettled([
      notifyRemoved({ athleteId: p.athleteId, actorId: p.actorId }),
      notifyLeavingCoaches(p),
    ]);
  } catch (err) {
    console.error('Academy membership push failed (the change is saved):', errorCode(err));
  }
}

/** Each coach whose trainee left the academy, except the one who took them out. */
export async function notifyLeavingCoaches(p: { name: string; actorId: string | null; leavingCoaches: string[] }): Promise<void> {
  await Promise.allSettled(p.leavingCoaches.filter((c) => c !== p.actorId).map((athleteId) => notifyAthlete({
    athleteId, kind: 'academy_trainee_removed', actorAthleteId: p.actorId,
    copy: (locale) => academyTraineeLeftCopy(locale, { names: [p.name] }), url: '/dashboard/academy?tab=members', tag: 'academy-trainees',
  })));
}
