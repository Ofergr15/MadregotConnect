/**
 * "This run is not one of the plan's workouts", said by staff. Kept as a `manual` row of
 * activity_plan_matches, so the matcher leaves the run alone as it does any manual choice; the
 * key names no workout. One per run (the table is unique on athlete + plan + key).
 */
const PREFIX = 'none:';

export const notPlannedKey = (activityId: string) => `${PREFIX}${activityId}`;
/** A stored key that says "no workout": a reader treats the run as not matched. */
export const isNotPlanned = (workoutKey: string | null | undefined) => !!workoutKey?.startsWith(PREFIX);
