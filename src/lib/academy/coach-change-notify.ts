import { errorCode } from '@/lib/errors/swallowed';
import { notifyAthlete } from '@/lib/push';
import {
  academyCoachAddedCopy, academyCoachAssignedCopy, academyTraineeRemovedCopy, academyTraineesAssignedCopy, type PushCopy,
} from '@/lib/notifications/copy';
import type { NotificationLocale } from '@/lib/notifications/locale';
import { joinHebrewList } from './trainee-coaches';

/** What changed between a trainee's old and new coaches (lib/academy/trainee-coaches SetCoachesResult). */
export interface CoachSetChange { after: string[]; added: string[]; removed: string[] }

/**
 * What the trainee hears when their coaches change; null when nobody joined (a coach
 * only left, or the order changed). Somebody joined the coaches they keep → "a coach was
 * added"; otherwise (a new set, or a first coach) → "your coach(es): …".
 */
export function traineeCoachMessage(
  change: CoachSetChange,
  nameOf: (id: string) => string,
): { kind: string; copy: (locale: NotificationLocale) => PushCopy } | null {
  if (!change.added.length) return null;
  const all = joinHebrewList(change.after.map(nameOf).filter(Boolean));
  const added = joinHebrewList(change.added.map(nameOf).filter(Boolean));
  return change.after.some((c) => !change.added.includes(c))
    ? { kind: 'academy_coach_added', copy: (locale) => academyCoachAddedCopy(locale, { coach: added, all }) }
    : { kind: 'academy_coach_assigned', copy: (locale) => academyCoachAssignedCopy(locale, { coach: all }) };
}

/**
 * One trainee's coaches changed: tell the trainee, each coach who lost them and each who
 * got them, as the members list does (manage-server runBulk). Whoever made the change is
 * not told as a coach. Best effort: the pair is saved, and a failed push never reads as a
 * failed change.
 */
export async function notifyCoachChange(o: {
  athleteId: string;
  traineeName: string;
  actorId: string | null;
  change: CoachSetChange;
  nameOf: (id: string) => string;
}): Promise<void> {
  const sends: Promise<unknown>[] = [];
  const mine = traineeCoachMessage(o.change, o.nameOf);
  if (mine) {
    sends.push(notifyAthlete({
      athleteId: o.athleteId, kind: mine.kind, actorAthleteId: o.actorId, copy: mine.copy,
      url: '/dashboard/academy', tag: 'academy-coach',
    }));
  }
  const toCoach = (athleteId: string, kind: string, copy: (locale: NotificationLocale) => PushCopy) => {
    if (athleteId === o.actorId) return;
    sends.push(notifyAthlete({ athleteId, kind, actorAthleteId: o.actorId, copy, url: '/dashboard/academy?tab=members', tag: 'academy-trainees' }));
  };
  const names = [o.traineeName];
  for (const c of o.change.removed) toCoach(c, 'academy_trainee_removed', (locale) => academyTraineeRemovedCopy(locale, { names }));
  for (const c of o.change.added) toCoach(c, 'academy_trainee_assigned', (locale) => academyTraineesAssignedCopy(locale, { names }));
  for (const r of await Promise.allSettled(sends)) if (r.status === 'rejected') console.error('Academy coach change: push failed:', errorCode(r.reason));
}
