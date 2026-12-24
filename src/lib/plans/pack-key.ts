import { COACH_ID } from '@/lib/constants';
import { testOnlyGroupIds } from '@/lib/athletes/test-accounts';
import type { createServerClient } from '@/lib/supabase/server';
import { paceGroupKeyFor, type PaceGroupKey } from './pace-group';

type GroupRow = { id: string; pace_profile: { marathonGoal?: string | number | null } | null };

/**
 * Whose paces a runner's watch gets, for a send (or a read that must agree with one) to people who
 * were already picked: the club's packs by goal, the App Review group left out as the club week
 * leaves it out (clubPaceGroupOf). It is a row in `groups` too, and with a goal on it it took a lane
 * and every slower pack got another pack's paces.
 *
 * Nobody is dropped here: with no pack, or in the review group, it is the middle one, as before.
 */
export async function packKeyReader(db: ReturnType<typeof createServerClient>): Promise<(groupId: string | null | undefined) => PaceGroupKey> {
  const [{ data }, testOnly] = await Promise.all([
    db.from('groups').select('id, pace_profile').eq('coach_id', COACH_ID),
    testOnlyGroupIds(db),
  ]);
  const packs = ((data || []) as GroupRow[]).filter((g) => !testOnly.has(g.id))
    .map((g) => ({ id: g.id, marathonGoal: g.pace_profile?.marathonGoal ?? null }));
  return (groupId) => paceGroupKeyFor(packs, groupId);
}
