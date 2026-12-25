import type { ParsedWorkout } from '@/lib/ai/types';
import { lanesDiffer, laneWorkouts, type Lane } from './group-lane';

/**
 * Whose paces a plan week's steps are in, and the factor that restates them to the
 * trainee's — the rule week-board has always drawn by, shared now by everything that
 * PRICES a plan too (the home card, the ⚡ עומס צפוי of screen 4, the week's load tile, the
 * dashed bars, C2's projection).
 *
 *   - the trainee's OWN plan row is written at their own threshold: scale 1;
 *   - the club's week carries a squad lane's paces (lane 1's on a unified plan, else their
 *     group's lane), restated by `drawAtSec / referenceSec`.
 *
 * Without a test of their own there is nothing to restate TO: the steps are read as stored
 * (scale 1), and stored means their OWN pack's paces (`forNoTest`), the ones their watch gets. A week kept
 * as one list has pack 1's on top, and everybody without a test was shown those. `DISPLAY_REFERENCE`
 * only sizes the session for drawing.
 */

/** Restating paces needs A threshold; with no test, a typical one only sizes the session. */
export const DISPLAY_REFERENCE = 300;

export interface PlanBasis {
  fromClub: boolean;
  /** The threshold the stored paces were written for. */
  referenceSec: number;
  /** The one to draw and price them at. */
  drawAtSec: number;
  /** drawAtSec / referenceSec — the factor every stored pace is multiplied by. */
  scale: number;
  /** A club week whose packs are not known: its paces are nobody's, and a screen shows it without them (pack-pace.ts). */
  packsUnclear?: true;
}

const isOneList = (parsed: unknown) => Array.isArray((parsed as { workouts?: unknown } | null)?.workouts);

/**
 * The club week's workouts (`extractWorkouts` of `parsed`) for somebody with no test: out of a week kept as one list,
 * their pack's paces. With a test the list stays as it is: its paces are pack 1's, and are restated from there.
 */
export function forNoTest(parsed: unknown, workouts: ParsedWorkout[], lane: Lane, thresholdSec: number | null): ParsedWorkout[] {
  if ((thresholdSec && thresholdSec > 0) || !isOneList(parsed) || !lanesDiffer(parsed)) return workouts;
  return laneWorkouts({ workouts }, lane);
}

export function planPaceBasis(input: {
  /** The plan row's athlete_id: set = the trainee's own week. */
  planAthleteId: string | null | undefined;
  parsedWorkouts: unknown;
  /** The pack whose version is read, by the packs' goals. Absent, no pack: the middle one. */
  lane?: Lane;
  /** Null: the packs are not clear, or were not read. */
  laneRefs: Record<Lane, number> | null;
  /** The trainee's threshold (sec/km), or null with no usable test. */
  thresholdSec: number | null;
}): PlanBasis {
  const own = input.thresholdSec && input.thresholdSec > 0 ? input.thresholdSec : null;
  if (input.planAthleteId || !input.laneRefs) {
    const ref = own ?? DISPLAY_REFERENCE;
    return { fromClub: !input.planAthleteId, referenceSec: ref, drawAtSec: ref, scale: 1, ...(input.planAthleteId ? {} : { packsUnclear: true as const }) };
  }
  const packOne = isOneList(input.parsedWorkouts) && !(own === null && lanesDiffer(input.parsedWorkouts));
  const lane: Lane = packOne ? 1 : input.lane ?? 2;
  const referenceSec = input.laneRefs[lane];
  const drawAtSec = own ?? referenceSec;
  return { fromClub: true, referenceSec, drawAtSec, scale: referenceSec > 0 ? drawAtSec / referenceSec : 1 };
}
