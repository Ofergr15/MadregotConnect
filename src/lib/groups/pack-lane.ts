// ── Which of the club week's three lists is a pack's ────────────────────────
//
// A club week is stored once per pack ({ group1, group2, group3 }), and nothing in it says whose each list is. The
// watch and a runner's own week go by the packs' marathon goals, fastest first (lib/plans/pace-group.ts). The screens
// about a whole pack read the number in its name, so a pack whose name has none, or that was renamed, got another
// pack's week. This is the same rule for a pack: it adds no order of its own, and it never guesses.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Lane } from '@/lib/academy/group-lane';
import type { ParsedWorkout } from '@/lib/ai/types';
import { testOnlyGroupIds } from '@/lib/athletes/test-accounts';
import { COACH_ID } from '@/lib/constants';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { clubPaceGroupOf, clubPaceGroupsClear, paceGroupKeyFor, type PaceGroupKey } from '@/lib/plans/pace-group';
import { PacksNotRead } from '@/lib/plans/pack-key';
import { resolveGroup } from '@/lib/utils';

export interface PackRow { id: string; name: string | null; pace_profile?: { marathonGoal?: string | number | null } | null }

/** `byGoal: false` = told by the name: the list is the one the watch sends, but which goal its paces are for is not sure. */
export interface PackLane { lane: Lane; byGoal: boolean }

const LANE: Record<PaceGroupKey, Lane> = { group1: 1, group2: 2, group3: 3 };

/**
 * The pack's lane among the club's groups, or null = not known. In order:
 * 1. three packs (or those and the fourth, on pack 3's list), each with a goal and no two equal: by goal, whatever the names say;
 * 2. otherwise the number in the pack's own name, but only when the watch gets that list too;
 * 3. otherwise not known. Never pack 1, never the middle one.
 * `testOnly` (the App Review group) is no pack; it reads the week its own runner reads: its name's, else the middle one.
 */
export function packLaneOf(groups: PackRow[], testOnly: Set<string>, packId: string): PackLane | null {
  const pack = groups.find((g) => g.id === packId);
  if (!pack) return null;
  const index = resolveGroup(pack.name).index;
  const named = index >= 0 ? ((index + 1) as Lane) : null;
  if (testOnly.has(packId)) return { lane: named ?? 2, byGoal: false };
  const packs = groups.filter((g) => !testOnly.has(g.id)).map((g) => ({ id: g.id, marathonGoal: g.pace_profile?.marathonGoal ?? null }));
  if (clubPaceGroupsClear(packs)) {
    const key = clubPaceGroupOf(packs, packId);
    return key ? { lane: LANE[key], byGoal: true } : null;
  }
  return named && LANE[paceGroupKeyFor(packs, packId)] === named ? { lane: named, byGoal: false } : null;
}

/** `packLaneOf` from the database. Throws PacksNotRead when a read failed: that is not "not known". */
export async function loadPackLane(db: SupabaseClient, packId: string): Promise<PackLane | null> {
  const [{ data, error }, testOnly] = await Promise.all([
    // Oldest first, as the watch batches read them: the order counts while the goals are not clear.
    db.from('groups').select('id, name, pace_profile').eq('coach_id', COACH_ID).order('created_at', { ascending: true }),
    testOnlyGroupIds(db, { orThrow: true }).catch((e) => { throw new PacksNotRead(e); }),
  ]);
  if (error) throw new PacksNotRead(error);
  return packLaneOf((data || []) as PackRow[], testOnly, packId);
}

/** The week is written per pack, and which list is this pack's is not known. Not "no plan" and not "no practice". */
export class PackLaneUnknownError extends Error {
  constructor(packId: string) { super(`which week is this pack's is not known: ${packId}`); }
}

/**
 * The pack's workouts in a club week, as its runners have them on the watch (plans/pack-copies.ts): its own list, also
 * when that is empty; the one list of a week written once for everybody, however it is stored; and when several lists
 * are stored and this pack's is not, the first, which is what its runners were sent. Null = not a club week.
 * Throws PackLaneUnknownError, or PacksNotRead.
 */
export async function packWorkouts(db: SupabaseClient, parsed: unknown, packId: string): Promise<ParsedWorkout[] | null> {
  if (!parsed) return null;
  const week = normalizeParsedWorkouts(parsed) as unknown as Partial<Record<PaceGroupKey, { workouts?: ParsedWorkout[] } | null>> & { workouts?: ParsedWorkout[] };
  if (Array.isArray(week.workouts)) return week.workouts;
  const stored = (['group1', 'group2', 'group3'] as const).map((key) => week[key]?.workouts).filter((l) => Array.isArray(l));
  if (stored.length < 2) return stored[0] ?? null;
  const found = await loadPackLane(db, packId);
  if (!found) throw new PackLaneUnknownError(packId);
  return week[`group${found.lane}`]?.workouts ?? stored[0] ?? null;
}
