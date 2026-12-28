/**
 * The CLUB's week, item 143: from this day on (YYYY-MM-DD) a morning and an evening workout of one day are both counted for a
 * runner, in the coach's table, the month and the roster. Before it only the day's first one is.
 *
 * Only a day the plan itself calls morning or evening: a warm-up, a main part and a cool-down stay one practice. It adds to
 * SECOND_WORKOUT_FROM (a trainee's own week) and does nothing without it, so it is that day or a later one.
 *
 * null = off. NEVER A DATE IN THE PAST, for the reason in ./second-workout-from; its test refuses one here too.
 */
export const SECOND_WORKOUT_CLUB_FROM: string | null = null;
/** The day SECOND_WORKOUT_CLUB_FROM was last changed (YYYY-MM-DD); null while it is null. */
export const SECOND_WORKOUT_CLUB_SET_ON: string | null = null;
