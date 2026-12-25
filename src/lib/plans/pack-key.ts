import { COACH_ID } from '@/lib/constants';
import { testOnlyGroupIds } from '@/lib/athletes/test-accounts';
import type { createServerClient } from '@/lib/supabase/server';
import { paceGroupKeyFor, type PaceGroupKey } from './pace-group';

type GroupRow = { id: string; pace_profile: { marathonGoal?: string | number | null } | null };

/** The packs could not be read, so nobody's paces are known. */
export class PacksNotRead extends Error {
  constructor(cause: unknown) {
    super('packs-not-read', { cause });
    this.name = 'PacksNotRead';
  }
}

/**
 * Whose paces a runner's watch gets, for a send (or a read that must agree with one) to people who
 * were already picked: the club's packs by goal, the App Review group left out as the club week
 * leaves it out (clubPaceGroupOf). It is a row in `groups` too, and with a goal on it it took a lane
 * and every slower pack got another pack's paces.
 *
 * Nobody is dropped here: with no pack, or in the review group, it is the middle one, as before.
 * Throws PacksNotRead when the packs can't be read: with none, everybody would be in the middle one.
 * The same when it is not known which group is the review group: it would be counted as a pack.
 * A send asks this before it queues, deletes or sends anything.
 */
export async function packKeyReader(db: ReturnType<typeof createServerClient>): Promise<(groupId: string | null | undefined) => PaceGroupKey> {
  const [{ data, error }, testOnly] = await Promise.all([
    db.from('groups').select('id, pace_profile').eq('coach_id', COACH_ID),
    testOnlyGroupIds(db, { orThrow: true }).catch((e) => { throw new PacksNotRead(e); }),
  ]);
  if (error) throw new PacksNotRead(error);
  const packs = ((data || []) as GroupRow[]).filter((g) => !testOnly.has(g.id))
    .map((g) => ({ id: g.id, marathonGoal: g.pace_profile?.marathonGoal ?? null }));
  return (groupId) => paceGroupKeyFor(packs, groupId);
}

/**
 * The pack (0-2) whose paces a run is graded by on its own screens: the paces its watch got. With no pack it
 * is the middle one. Null when the packs or the runner's row (`who`) could not be read: the screen opens, and
 * nothing on it is graded, because the middle pack's paces may be another pack's.
 */
export async function packIndexForGrading(
  db: ReturnType<typeof createServerClient>,
  who: PromiseLike<{ data: unknown; error: unknown }>,
): Promise<0 | 1 | 2 | null> {
  const [key, runner] = await Promise.all([packKeyReader(db).catch(() => null), who]);
  if (!key || runner.error) return null;
  return ({ group1: 0, group2: 1, group3: 2 } as const)[key((runner.data as { group_id?: string | null } | null)?.group_id)];
}
