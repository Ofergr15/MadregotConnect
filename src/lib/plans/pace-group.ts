/**
 * Which of a plan's three pace variants belongs to which club group.
 *
 * A published plan stores `{ group1, group2, group3 }` — the same week at three
 * paces. Nothing in the database says which club group is which variant; the rule
 * has always been implicit in the planner's UI, which sorts the groups by
 * marathon goal (fastest first) and hands slot 1 to the fastest.
 *
 * That was fine while the planner was the only thing pushing workouts. It is not
 * fine now that an athlete can push their OWN week from the dashboard
 * (bc77a4a2): a second implementation of this rule that disagreed by one index
 * would put the wrong paces on a real person's watch, which is worse than not
 * offering the button. So the rule lives here, once, and both callers read it.
 */

export type PaceGroupKey = 'group1' | 'group2' | 'group3';

export interface PaceGroupSource {
  id: string;
  /** As `/api/groups` returns it: a string off `pace_profile.marathonGoal`, often ''. */
  marathonGoal?: string | number | null;
  /**
   * Only test accounts are in it (the App Review demo group — lib/athletes/test-accounts
   * `testOnlyGroupIds`). It is not one of the club's packs: the club-week rule below ignores it.
   */
  testOnly?: boolean;
}

/**
 * Groups whose goal can't be read sort LAST, behind every real time, and ties
 * among them break by input order — which is `/api/groups`' order, and which
 * `Array.prototype.sort` preserves.
 */
const NO_GOAL = Number.MAX_SAFE_INTEGER;

/**
 * Goal → minutes.
 *
 * `marathonGoal` is free text the coach types into the group editor, and what is
 * actually in production is `"SUB 2:30"`, `"SUB 2:35"`, `"SUB 2:45"`. The
 * planner's original comparator did `parseFloat(marathonGoal)`, which returns
 * NaN on all three — so the sort it looked like it was doing has never done
 * anything, and the real mapping has always been the row order `/api/groups`
 * happened to return (fastest group created first, so it came out right).
 *
 * Reading the H:MM out of the string makes the rule mean what it says. On the
 * three real groups it gives the same answer the row order gives today; the
 * difference is that it keeps giving the right answer if a group is renamed,
 * re-created, or added out of order.
 */
function goalOf(group: PaceGroupSource): number {
  const raw = group.marathonGoal;
  if (raw === null || raw === undefined || raw === '') return NO_GOAL;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NO_GOAL;

  const clock = String(raw).match(/(\d{1,2}):(\d{2})/);
  if (clock) {
    const [, h, m] = clock;
    return Number(h) * 60 + Number(m);
  }
  // A bare number — treat it as hours, the only reading of "3" for a marathon.
  const bare = parseFloat(String(raw));
  return Number.isFinite(bare) ? bare * 60 : NO_GOAL;
}

/**
 * Fastest goal first, unset goals last. Exported because the planner shows the
 * groups in this order and labels them "group N" off the index — the same rule
 * read twice, which is the thing this file exists to prevent.
 */
export function sortByPaceGroup<T extends PaceGroupSource>(groups: T[]): T[] {
  return [...groups].sort((a, b) => goalOf(a) - goalOf(b));
}

/** group id → plan variant, fastest group first. Beyond the third group, everyone shares group3. */
export function paceGroupMap(groups: PaceGroupSource[]): Record<string, PaceGroupKey> {
  const sorted = sortByPaceGroup(groups);
  const map: Record<string, PaceGroupKey> = {};
  sorted.forEach((g, i) => {
    map[g.id] = i === 0 ? 'group1' : i === 1 ? 'group2' : 'group3';
  });
  return map;
}

/**
 * One athlete's variant. An athlete with no group — or one in a group the caller
 * didn't load — gets `group2`, the middle: the planner's long-standing default,
 * and the one whose paces are wrong by the least if the guess is wrong at all.
 */
export function paceGroupKeyFor(
  groups: PaceGroupSource[],
  groupId: string | null | undefined,
): PaceGroupKey {
  if (!groupId) return 'group2';
  return paceGroupMap(groups)[groupId] || 'group2';
}

/**
 * Is the club's pace-group ordering trustworthy enough to drop people by it? Only when the
 * club has three groups, or those and the one fourth pack below, and every goal reads as a time (`goalOf`), all different.
 * Two groups, a fifth group, a goal like "TBD" or two equal goals all make "fastest first"
 * a guess — and dropping a runner off the club week on a guess is worse than the old
 * `group2` default. Readers that would filter or clean check this first and refuse.
 *
 * THE FOURTH PACK (Ofer, 2.1.2027: one, opened by hand in the database). A plan has three lists, so the slowest of four
 * packs runs pack 3's (as in `paceGroupMap`), and its own pace is in the step's text on every watch:
 * "3:40 (3:50) ((4:00)) (((4:10)))". Its goal has to be the slowest: a faster one moves every pack after it.
 */
export function clubPaceGroupsClear(groups: PaceGroupSource[]): boolean {
  // The App Review demo group is a row in `groups` too. Counted, it made "exactly three" false in
  // production (22.12) and quietly switched the rule off: runners with no pack got pack 2's week.
  const packs = groups.filter((g) => !g.testOnly);
  if (packs.length !== 3 && packs.length !== 4) return false;
  const goals = packs.map(goalOf);
  return goals.every((g) => g !== NO_GOAL) && new Set(goals).size === packs.length;
}

/** The fourth pack (above), or null. For a reader of "packs 1-3": it runs pack 3's list and is not pack 3. */
export function fourthPackId(groups: PaceGroupSource[]): string | null {
  return clubPaceGroupsClear(groups) ? sortByPaceGroup(groups.filter((g) => !g.testOnly))[3]?.id ?? null : null;
}

/** A marathon goal outside these minutes is a typing mistake or another unit, not a pack's goal. */
const GOAL_MIN = 120, GOAL_MAX = 480;

/**
 * The goals of the club's packs 1, 2 and 3 in minutes, by the club week's own order (`clubPaceGroupOf`:
 * fastest goal first, the test-only group left out). Null when that order would be a guess.
 */
export function clubPaceGoals(groups: PaceGroupSource[]): [number, number, number] | null {
  if (!clubPaceGroupsClear(groups)) return null;
  const goals = sortByPaceGroup(groups.filter((g) => !g.testOnly)).map(goalOf).slice(0, 3);
  return goals.every((g) => g >= GOAL_MIN && g <= GOAL_MAX) ? (goals as [number, number, number]) : null;
}

/** Why the cleanup refused to run (`clubPaceGroupsClear` false). */
export const PACE_GROUPS_UNCLEAR = 'pace groups unclear' as const;

/** What such a write answers (400): the app reads `code`. */
export const PACE_GROUPS_UNCLEAR_ANSWER = { error: PACE_GROUPS_UNCLEAR, reason: 'pace-groups-unclear', code: 'pace-groups-unclear' } as const;

/** For a write that needs the packs' order and found it unclear: nothing may be written on a guess. */
export class PaceGroupsUnclearError extends Error {
  constructor() { super(PACE_GROUPS_UNCLEAR); }
}

/**
 * The owner's rule (Ofer, 2026-12-01): ONLY runners in pace group 1, 2 or 3 (and the fourth pack, on 3's list) receive the
 * club week. So for a CLUB week there is no `group2` default: an athlete with no group
 * (an academy-only trainee, someone not placed yet) or in a group the caller didn't load
 * gets `null` — they are skipped, never guessed into the middle pack.
 *
 * SAFETY: only while `clubPaceGroupsClear(groups)`. Otherwise the ordering is unreliable and
 * this answers exactly what the club week always did — `paceGroupKeyFor`, `group2` default
 * included — so nobody is dropped on a guess (review of #480).
 *
 * The planner (plan/new pushToAthletes), the Saturday screen's batches
 * (lib/week-setup/watch-batches) and the send route (api/garmin/push-workouts) all
 * read it, so the three can't disagree about who gets the week.
 */
export function clubPaceGroupOf(
  groups: PaceGroupSource[],
  groupId: string | null | undefined,
): PaceGroupKey | null {
  // The App Review group takes no lane, whether the order is clear or a guess.
  const packs = groups.filter((g) => !g.testOnly);
  if (!clubPaceGroupsClear(groups)) return paceGroupKeyFor(packs, groupId);
  if (!groupId) return null;
  const i = sortByPaceGroup(packs).findIndex((g) => g.id === groupId);
  return i === 0 ? 'group1' : i === 1 ? 'group2' : i >= 2 ? 'group3' : null;
}

/** Why a club-week send left an athlete out — the `skipped` value in push-workouts' results. */
export const NOT_IN_PACE_GROUP = 'not-in-pace-group' as const;

/**
 * Pack 1-4 as 0-3, for a screen that draws or picks by pack: the club's packs, without the App Review group.
 * No pack is the middle one, as in `paceGroupKeyFor`.
 */
export function packIndexOf(groups: PaceGroupSource[], groupId: string | null | undefined): 0 | 1 | 2 | 3 {
  if (groupId && groupId === fourthPackId(groups)) return 3;
  return ({ group1: 0, group2: 1, group3: 2 } as const)[paceGroupKeyFor(groups.filter((g) => !g.testOnly), groupId)];
}
