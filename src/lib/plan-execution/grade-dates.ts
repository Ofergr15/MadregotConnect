/**
 * The first day (YYYY-MM-DD, the runner's own date) whose runs each new grading rule is for. null = the rule is off,
 * whatever its switch says, and nothing is read for it. A run from before the day keeps the grade it has.
 */
/** Row 90, with the switch `athlete_saturday_run_on_sunday`: the day of the RUN, so a Sunday (./day-late.ts). */
export const DAY_LATE_FROM: string | null = null;
/** Row 115, with the switch `athlete_score_all_main_parts` (./main-parts.ts). */
export const MAIN_PARTS_FROM: string | null = null;
