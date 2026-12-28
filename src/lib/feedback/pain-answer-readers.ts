import type { loadAthleteFeeds } from '@/lib/academy/data-feed-server';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { momentOf, painAnswersOpenSince, painRelations, unreadable } from './pain-relations';
import { callerMaySeePain, painEyes } from './pain-server';

// The staff routes that carry the pain answer of a run ask here: staffMaySeePain (./pain-server) first, then the
// trainee's own coach (./pain-relations). With `pain_answers_to_leaders` off it is staffMaySeePain and nothing else.
//
// The trainee's own coach reads only what was given since the switch opened for them, so every question says from when
// the thing it asks about is: the time of one answer or, for something built from many (a week, "no pain in 14 days"),
// the start of all of it. Who reads by staffMaySeePain reads as before, whenever it was given.

type Db = Parameters<typeof loadAthleteFeeds>[0];

/** `givenAt`: when the answer was given, or where the days it is built from start. Without it only the staff rule says yes. */
export type SeesAnswer = (id: string | null | undefined, givenAt: string | null | undefined) => boolean;

const NOBODY = { ids: new Set<string>(), since: Infinity };

/** The runners out of the staff rule whose coach this staff caller is, and since when it is open. A failed read hides. */
async function coachedOf(db: Db, caller: VerifiedCaller, runnerIds: string[]): Promise<{ ids: Set<string>; since: number }> {
  if (!runnerIds.length || !caller.athleteId || !caller.isStaff) return NOBODY;
  const since = await painAnswersOpenSince(db, caller.athleteId);
  if (since === null) return NOBODY;
  try {
    const relations = await painRelations(db, { athleteId: caller.athleteId, isStaff: true }, runnerIds);
    // A leader who is staff too reads their pack where every leader does: here the words and the thread come along.
    return { ids: new Set([...relations].filter(([, r]) => r === 'coach').map(([id]) => id)), since };
  } catch (err) {
    unreadable(err);
    return NOBODY;
  }
}

/** `painEyes` for the answers of a run, on a staff route: the staff rule, and the trainee's own coach. `cover` as in ./pain-server. */
export async function painAnswerEyes(db: Db, caller: VerifiedCaller, runnerIds: string[], opts: { cover?: boolean } = {}): Promise<SeesAnswer> {
  const staff = await painEyes(db, caller, runnerIds, opts);
  // Whoever covers is asked about by date, so here they are among those the staff rule does not open.
  const coached = await coachedOf(db, caller, [...new Set(runnerIds)].filter((id) => id && !staff(id)));
  return (id, givenAt) => staff(id, givenAt) || (!!id && coached.ids.has(id) && (momentOf(givenAt) ?? -Infinity) >= coached.since);
}

/** `callerMaySeePain` for the answers of a run, on a staff route. `givenAt` as in SeesAnswer. */
export async function callerMaySeePainAnswer(db: Db, caller: VerifiedCaller, runnerId: string, givenAt: string | null | undefined): Promise<'owner' | 'staff' | null> {
  const access = await callerMaySeePain(db, caller, runnerId);
  if (access) return access;
  const coached = await coachedOf(db, caller, [runnerId]);
  return coached.ids.has(runnerId) && (momentOf(givenAt) ?? -Infinity) >= coached.since ? 'staff' : null;
}

/** The start of the last `days` days, for something built from all of them. */
export const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();

/** The days the `pain` of a roster row is built from (coach/roster-server.ts reads 35 whole ones, so a day more here): the last 14, and the repeat before them. */
export const ROSTER_PAIN_DAYS = 36;
