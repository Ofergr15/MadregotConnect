/**
 * No AI for youth (owner rule, 14.12; flag `youth_no_ai`, club scope, default off).
 */
import type { YouthRead } from './world';

/**
 * Whether a U21 youth's data — or a youth caller — may NOT reach a model: the data's owner is youth, or the
 * caller is a youth. Staff do not lift it: a coach's @aicoach on a youth's run is refused too. Fails closed on
 * a failed youth read.
 */
export function aiWithheld(youth: YouthRead, ownerId: string | null | undefined, callerId?: string | null): boolean {
  if (youth.failed) return true;
  if (youth.ids.size === 0) return false;
  return (!!ownerId && youth.ids.has(ownerId)) || (!!callerId && youth.ids.has(callerId));
}
