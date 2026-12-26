import type { WorkoutStep } from '@/lib/ai/types';
import { isStrengthSession } from '@/lib/activities/strength-adherence';

/** What the choice below reads of a planned workout. */
interface DaySession {
  name?: string | null;
  workoutName?: string | null;
  optional?: boolean;
  distanceMinKm?: number;
  steps?: WorkoutStep[];
}

const hasDistance = (steps: WorkoutStep[]): boolean => steps.some((s) => s.durationType === 'distance' || hasDistance(s.repeatSteps ?? []));

/**
 * Surely not a run: strength by its name, or a row with nothing to do in it. A name that says run, written km or a
 * step measured in distance make it a run. A ride or a swim with steps is not known here, and counts as a run.
 */
export function isNotRun(w: DaySession): boolean {
  const steps = w.steps ?? [];
  const names = [w.name, w.workoutName];
  if (w.distanceMinKm || hasDistance(steps) || names.some((n) => /ריצ|\brun/i.test(n ?? ''))) return false;
  return !steps.length || names.some((n) => isStrengthSession(n));
}

/**
 * For figures about running that hold one workout of a day: `picked`, or the day's first run when `picked` is not a run. Between two runs nothing is chosen here. A run nobody has to do never takes the place of what they do.
 */
export function runOfDay<T extends DaySession>(picked: T, day: readonly T[]): T {
  if (!isNotRun(picked)) return picked;
  return day.find((w) => (w.steps?.length || w.distanceMinKm) && !isNotRun(w) && (!w.optional || picked.optional)) ?? picked;
}
