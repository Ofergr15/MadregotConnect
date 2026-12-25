import type { PlannedWorkout } from './adherence';

/**
 * The low and high ends of what a set of sessions asks for, metres: they stand beside
 * `plannedMidpointMetres`, the sum every screen already prints, and never replace it. Only a
 * range the coach wrote opens the two ends; one number, or a range which is this app's own
 * estimate from time and pace, adds the same figure to both.
 */
export function plannedEndsMetres(planned: Array<Pick<PlannedWorkout, 'distanceMin' | 'distanceMax' | 'distanceWritten'>>): { min: number; max: number } {
  let min = 0, max = 0;
  for (const p of planned) {
    const mid = (p.distanceMin + p.distanceMax) / 2;
    min += p.distanceWritten ? p.distanceMin : mid;
    max += p.distanceWritten ? p.distanceMax : mid;
  }
  return { min: Math.round(min), max: Math.round(max) };
}
