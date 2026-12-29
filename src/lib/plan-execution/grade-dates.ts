/**
 * The first day (YYYY-MM-DD, the runner's own date) whose runs each new grading rule is for. null = the rule is off,
 * whatever its switch says, and nothing is read for it. A run from before the day keeps the grade it has.
 */
/**
 * Row 90, with the switch `athlete_saturday_run_on_sunday`: the day of the RUN, so a Sunday (./day-late.ts).
 * When opened later, move this day forward first: scores people have already seen would change. If it is still closed on
 * 5 February, move the day forward in the next server version, because from the 6th the switch is read on every path and a
 * failed read stops them.
 */
export const DAY_LATE_FROM: string | null = '2027-02-07';
/**
 * Rows 115 and 180, with the switches `athlete_score_all_main_parts` (every main part counts for the pace) and
 * `athlete_score_no_warmup` (the warm-up and the cool-down are not repetitions), both read in ./score-rules.ts. One day for
 * both, and the two switches go on together, before it: then a score changes once. When opened later, move both days
 * forward first: scores people have already seen would change. A failed read of these two is the old score.
 */
export const MAIN_PARTS_FROM: string | null = '2027-02-07';
export const NO_WARMUP_FROM: string | null = '2027-02-07';
/**
 * `score_one_truth` (./one-truth.ts), read in ./score-rules.ts too: the first day it can be for. It is for the runs from the first
 * Sunday after it was turned on, when that is later, so a week that is over or under way never changes. A failed read is the old score.
 */
export const ONE_TRUTH_FROM: string | null = '2027-02-07';
