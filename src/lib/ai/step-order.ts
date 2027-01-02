import type { WorkoutStep } from './types';

/**
 * Every step with its place, the ones inside a repeat too. The model numbers the steps of a workout and leaves out the number of those
 * inside a repeat, and the installed iPhone app refuses the WHOLE week over one missing `order` (2.1.2027: a week that was read well was
 * shown as "הקריאה לא הצליחה"). A number that is there stays. The same list comes back when nothing was missing.
 */
export function numberSteps<T extends WorkoutStep>(steps: T[]): T[] {
  const out = steps.map((s, i) => {
    const inner = s.repeatSteps && numberSteps(s.repeatSteps);
    const numbered = Number.isInteger(s.order);
    return numbered && inner === s.repeatSteps ? s : { ...s, ...(numbered ? {} : { order: i + 1 }), ...(inner ? { repeatSteps: inner } : {}) };
  });
  return out.every((s, i) => s === steps[i]) ? steps : out;
}

/** The same for a week. Anything that is not a list of workouts is left as it is. */
export function numberWeek<P>(plan: P): P {
  const workouts = (plan as { workouts?: unknown } | null)?.workouts;
  if (!Array.isArray(workouts)) return plan;
  return { ...plan, workouts: workouts.map((w) => (Array.isArray(w?.steps) ? { ...w, steps: numberSteps(w.steps) } : w)) };
}
