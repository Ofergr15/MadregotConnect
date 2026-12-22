import type { GroupedWeeklyPlans, ParsedWorkout } from '@/lib/ai/types';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import type { PaceGroupKey } from '@/lib/plans/pace-group';
import { withGroupPaces } from '@/lib/plans/watch-paces';
import { extractWorkouts } from '@/lib/plans/workout-parsing';

/**
 * EACH PACK'S COPY OF A CLUB WEEK, whichever way the week is stored, for the senders.
 *
 *   · `{ group1, group2, group3 }` (the web planner): each pack its own list.
 *   · `{ workouts }` (the plan builder, the PDF import): one list carrying every pack's pace,
 *     split by the planner's own rule (lib/ai/splitGroups).
 *   · a pack with no list of its own (a week stored with group1 only): the list the runner is
 *     shown, i.e. the first one stored (extractWorkouts; plans/week and feed/my-week fall back
 *     the same way). Before, they saw a week on their phone that no send put on the watch.
 *
 * A list that IS stored and is empty stays empty: that pack's week was not written (an approved
 * suggestion for one pack only), and pack 1's paces are not a guess to put on a wrist.
 *
 * Null when nothing here is a club week with workouts (a legacy day-keyed blob, an empty plan).
 * Club weeks only: a trainee's own week is one person's, never split.
 */
export function packCopies(stored: unknown): GroupedWeeklyPlans | null {
  if (!stored || typeof stored !== 'object') return null;
  const byKey = stored as Record<string, { workouts?: ParsedWorkout[] } | undefined>;
  const shown = extractWorkouts(stored).map((w) => ({ ...w, steps: w.steps ?? [] }));
  const split = splitIntoGroups({ workouts: shown });
  const copy = (key: PaceGroupKey) => {
    const own = byKey[key]?.workouts;
    return normalizeWorkoutParts({ workouts: Array.isArray(own) ? own : split[key].workouts });
  };
  const out: GroupedWeeklyPlans = { group1: copy('group1'), group2: copy('group2'), group3: copy('group3') };
  return Object.values(out).some((g) => g.workouts.length > 0) ? out : null;
}

/** One pack's week as it goes to a watch: its own paces as targets, all three in the step's text. */
export function packWeekForWatch(copies: GroupedWeeklyPlans, key: PaceGroupKey): ParsedWorkout[] {
  return withGroupPaces(copies[key].workouts, copies);
}

/** The 409 body of a club send that would reach nobody (GET week-setup/watches, POST garmin/push-workouts). */
export const NOTHING_TO_SEND = {
  error: 'אין מה לשלוח: אין בתוכנית אימונים לרצים האלה',
  code: 'nothing_to_send',
} as const;
