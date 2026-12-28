import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';

/**
 * The threshold (sec/km) a stored workout's paces were worked out from, kept on the workout itself (`pacedFor`).
 *
 * A new test does not re-price the weeks that are stored, so the trainee's threshold today is not always the one the
 * paces came from: 4:30 paces read against a 4:20 test became 104% for whoever they were copied to. A copy, a day that is
 * opened again and the book's import read the paces against this; with none, against today's threshold, as before.
 *
 * `of` is a mark of the paces it was said of. An app, a page or an older server that changes a pace sends the field back
 * as it came, and then it is about other paces: it counts as not there.
 *
 * `moved`: for each step with a pace, in their order, that pace and how far the update (`paceAdjust`) moved it, so that the next one
 * does not have to guess (pace-kinds.ts `appliedShift`). Each is about its own step: where one pace was changed since, the others are
 * still known. Another number of steps, two of one pace that were moved differently (they may have changed places), or anything that
 * is not this shape: not known.
 *
 * With `moved` and no threshold: a pace in it was typed as a number, or it is not known where they are from. To the same trainee it stays
 * that number after a new test, and everybody reads it against the threshold of today.
 *
 * For the server and the coach's screens. Nothing of it goes to a watch, to the trainee or to another trainee's copy.
 */
const pacedSteps = (steps: WorkoutStep[] | null | undefined): WorkoutStep[] => (Array.isArray(steps) ? steps : []).flatMap((s) => !s ? [] : [
  ...(s.targetPaceMinPerKm || s.targetPaceMaxPerKm ? [s] : []),
  ...pacedSteps(s.repeatSteps),
]);
const ends = (s: WorkoutStep) => [s.targetPaceMinPerKm ?? null, s.targetPaceMaxPerKm ?? null] as const;

/** A mark of the paces in these steps, and of nothing else. Null = no pace in them. */
export function markOf(steps: WorkoutStep[] | undefined): string | null {
  const list = pacedSteps(steps).map(ends);
  if (!list.length) return null;
  let h = 5381;
  for (const c of JSON.stringify(list)) h = (Math.imul(h, 33) ^ c.charCodeAt(0)) >>> 0;
  return h.toString(36);
}

/** How far the update moved the pace of each of these steps, sec/km. */
export type Moves = ReadonlyMap<WorkoutStep, number>;
const listed = (steps: WorkoutStep[] | undefined, moves: Moves) => pacedSteps(steps).map((s) => [...ends(s), moves.get(s) ?? 0] as [number | null, number | null, number]);

/**
 * The workout, said to be priced from this threshold. No threshold, or no pace in it: without the field.
 * `moves`: for paces that hold an update. With none given, paces that hold none were not moved, and of the others it is not said.
 */
export function withPacedFor<T extends ParsedWorkout>(workout: T, thresholdSec: number | null | undefined, moves?: Moves): T {
  const { pacedFor: _was, ...rest } = workout;
  const of = thresholdSec && thresholdSec > 0 ? markOf(workout.steps) : null;
  const known = moves ?? (workout.paceAdjust ? null : new Map());
  return (of ? { ...rest, pacedFor: { thresholdSec, of, ...(known ? { moved: listed(workout.steps, known) } : {}) } } : rest) as T;
}

/** What the workout says of its steps, for those whose pace is still the one it was said of. Null = it says nothing that can be read. */
export function movesOf(workout: Pick<ParsedWorkout, 'steps' | 'pacedFor'>): Moves | null {
  const moved = (workout.pacedFor as { moved?: unknown } | null | undefined)?.moved;
  const steps = pacedSteps(workout.steps);
  if (!Array.isArray(moved) || moved.length !== steps.length) return null;
  const out = new Map<WorkoutStep, number>(), byPace = new Map<string, Set<number>>();
  const paceOf = (s: WorkoutStep) => ends(s).join('-');
  steps.forEach((s, i) => {
    const said: unknown = moved[i];
    if (!Array.isArray(said) || said.length !== 3) return;
    const [min, max] = ends(s), by: unknown = said[2];
    if (said[0] === min && said[1] === max && typeof by === 'number' && Number.isFinite(by) && by < (min || max)!) {
      out.set(s, by);
      byPace.set(paceOf(s), (byPace.get(paceOf(s)) ?? new Set()).add(by));
    }
  });
  for (const s of steps) if ((byPace.get(paceOf(s))?.size ?? 0) > 1) out.delete(s);
  return out;
}

/** The workout, said only how far its paces were moved, and not what threshold they are from. */
export function withMoves<T extends ParsedWorkout>(workout: T, moves: Moves): T {
  return { ...workout, pacedFor: { moved: listed(workout.steps, moves) } };
}

/** The threshold its paces are from. Null = not known. */
export function pacedForSec(workout: Pick<ParsedWorkout, 'steps' | 'pacedFor'>): number | null {
  const f = workout.pacedFor as { thresholdSec?: unknown; of?: unknown } | null | undefined;
  return typeof f?.thresholdSec === 'number' && f.thresholdSec > 0 && f.of === markOf(workout.steps) ? f.thresholdSec : null;
}

/** The workout without the field, for comparing what is in it. */
export function withoutPacedFor<T>(workout: T): T {
  if (!workout || typeof workout !== 'object' || !('pacedFor' in workout)) return workout;
  const { pacedFor: _f, ...rest } = workout as T & { pacedFor?: unknown };
  return rest as T;
}
