import { COACH_ID } from '@/lib/constants';
import { testOnlyGroupIds } from '@/lib/athletes/test-accounts';
import type { createServerClient } from '@/lib/supabase/server';
import { clubPaceGroupOf, fourthPackId, paceGroupKeyFor, type PaceGroupKey, type PaceGroupSource } from './pace-group';

type GroupRow = { id: string; pace_profile: { marathonGoal?: string | number | null } | null };

/** The packs could not be read, so nobody's paces are known. */
export class PacksNotRead extends Error {
  constructor(cause: unknown) {
    super('packs-not-read', { cause });
    this.name = 'PacksNotRead';
  }
}

/** The club's groups, the App Review one marked. Throws PacksNotRead when they, or which one that is, can't be read. */
async function packSources(db: ReturnType<typeof createServerClient>): Promise<PaceGroupSource[]> {
  const [{ data, error }, testOnly] = await Promise.all([
    db.from('groups').select('id, pace_profile').eq('coach_id', COACH_ID),
    testOnlyGroupIds(db, { orThrow: true }).catch((e) => { throw new PacksNotRead(e); }),
  ]);
  if (error) throw new PacksNotRead(error);
  return ((data || []) as GroupRow[]).map((g) => ({ id: g.id, marathonGoal: g.pace_profile?.marathonGoal ?? null, testOnly: testOnly.has(g.id) }));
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
  return (await packReaders(db)).keyOf;
}

/**
 * `keyOf`: packKeyReader's answer. `clubPackOf`: the pack a send of the club's week takes this runner in, null when it
 * leaves them out (pace-group clubPaceGroupOf). `isFourth`: in the fourth pack, which `keyOf` answers as pack 3. One read for all.
 */
export async function packReaders(db: ReturnType<typeof createServerClient>): Promise<{
  keyOf: (groupId: string | null | undefined) => PaceGroupKey;
  clubPackOf: (groupId: string | null | undefined) => PaceGroupKey | null;
  isFourth: (groupId: string | null | undefined) => boolean;
}> {
  const sources = await packSources(db);
  const packs = sources.filter((g) => !g.testOnly);
  const fourth = fourthPackId(sources);
  return { isFourth: (groupId) => !!groupId && groupId === fourth, keyOf: (groupId) => paceGroupKeyFor(packs, groupId), clubPackOf: (groupId) => clubPaceGroupOf(sources, groupId) };
}
