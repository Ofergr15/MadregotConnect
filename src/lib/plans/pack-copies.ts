import type { GroupedWeeklyPlans, ParsedWorkout } from '@/lib/ai/types';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import type { PaceGroupKey } from '@/lib/plans/pace-group';
import { withGroupPaces } from '@/lib/plans/watch-paces';
import { extractWorkouts, hasSteps } from '@/lib/plans/workout-parsing';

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

/**
 * A week staff wrote by hand for one runner (personal-week.ts), as each pack has it: the club's days in it are that pack's, the
 * runner's own days as they were written. As one list it gave every runner pack 1's paces on the club's days, with the other packs'
 * beside them. Null when the row was not written to be read so (`inOwnWeek`): then it goes as it is stored.
 */
export function clubDaysByPack(stored: unknown): GroupedWeeklyPlans | null {
  const week = stored as { inOwnWeek?: unknown; personalDays?: unknown; workouts?: unknown } | null | undefined;
  if (week?.inOwnWeek !== true || !Array.isArray(week.personalDays)) return null;
  const own = new Set<unknown>(week.personalDays);
  const copies = packCopies(stored);
  // The packs' own lists hold the runner's days as written; the one list was split, those days too.
  if (!copies || !Array.isArray(week.workouts)) return copies;
  const written = new Map(normalizeWorkoutParts({ workouts: week.workouts as ParsedWorkout[] }).workouts.filter((w) => own.has(w.dayOfWeek)).map((w) => [w.workoutKey, w]));
  const pack = (key: PaceGroupKey) => ({ ...copies[key], workouts: copies[key].workouts.map((w) => written.get(w.workoutKey) ?? w) });
  return { group1: pack('group1'), group2: pack('group2'), group3: pack('group3') };
}

/** One pack's week as it goes to a watch: its own paces as targets, all three in the step's text. */
export function packWeekForWatch(copies: GroupedWeeklyPlans, key: PaceGroupKey): ParsedWorkout[] {
  return withGroupPaces(copies[key].workouts, copies);
}

/**
 * The days of week (0 = Sunday) on which each pack has a workout, from the copy its watch gets. A week written for
 * one runner as one list is the same for every key, and so is a blob that is not a club week.
 * `same`: the three packs train on the same days, so whose pack it is does not matter.
 */
export function packDays(plan: { parsed_workouts: unknown; athlete_id?: string | null } | null | undefined): { of: (key: PaceGroupKey) => number[]; same: boolean } {
  const stored = plan?.parsed_workouts;
  const days = (list: ParsedWorkout[]) => [...new Set(list.filter(hasSteps).map((w) => w.dayOfWeek))].sort((a, b) => a - b);
  const oneList = !!plan?.athlete_id && Array.isArray((stored as { workouts?: unknown } | null)?.workouts);
  const copies = oneList ? null : packCopies(stored);
  if (!copies) { const all = days(extractWorkouts(stored as Parameters<typeof extractWorkouts>[0])); return { of: () => all, same: true }; }
  const by = { group1: days(copies.group1.workouts), group2: days(copies.group2.workouts), group3: days(copies.group3.workouts) };
  return { of: (key) => by[key], same: String(by.group1) === String(by.group2) && String(by.group2) === String(by.group3) };
}

export interface PlannedSession { day: number; key: string }

/** Each pack's workouts by day (0 = Sunday) and key, from the copy its watch gets. As `packDays`, one list is the same for every pack. */
export function packSessions(plan: { parsed_workouts: unknown; athlete_id?: string | null } | null | undefined): (key: PaceGroupKey) => PlannedSession[] {
  const stored = plan?.parsed_workouts;
  const oneList = !!plan?.athlete_id && Array.isArray((stored as { workouts?: unknown } | null)?.workouts);
  const copies = oneList ? null : packCopies(stored);
  const of = (list: ParsedWorkout[]) => list.filter(hasSteps).flatMap((w) => (w.workoutKey ? [{ day: w.dayOfWeek, key: w.workoutKey }] : []));
  if (copies) return (key) => of(copies[key].workouts);
  const all = of(normalizeWorkoutParts({ workouts: extractWorkouts(stored as Parameters<typeof extractWorkouts>[0]) }).workouts);
  return () => all;
}

/** The keys of every session of a stored plan, of all its packs. A session keeps its key when it is moved for one runner. */
export function planKeys(plan: { parsed_workouts: unknown; athlete_id?: string | null } | null | undefined): Set<string> {
  const stored = plan?.parsed_workouts;
  const oneList = !!plan?.athlete_id && Array.isArray((stored as { workouts?: unknown } | null)?.workouts);
  const copies = oneList ? null : packCopies(stored);
  const lists = copies ? Object.values(copies).map((c) => c.workouts) : [normalizeWorkoutParts({ workouts: extractWorkouts(stored as Parameters<typeof extractWorkouts>[0]) }).workouts];
  return new Set(lists.flat().filter(hasSteps).flatMap((w) => w.workoutKey ?? []));
}

/** The 409 body of a club send that would reach nobody (GET week-setup/watches, POST garmin/push-workouts). */
export const NOTHING_TO_SEND = {
  error: 'אין מה לשלוח: אין בתוכנית אימונים לרצים האלה',
  code: 'nothing_to_send',
} as const;

/** The same answer when there are workouts, and every one of them is behind (lib/garmin/push-week `behind`). */
export const NOTHING_LEFT_TO_SEND = {
  error: 'אין מה לשלוח: הימים האלה כבר עברו, או שהאימון כבר בוצע',
  code: 'nothing_to_send',
} as const;
