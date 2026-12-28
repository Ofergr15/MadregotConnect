/**
 * "I did not run today", said by the runner (`day_report`). Kept where an answer about no run is kept already: a `workout_feedback` row with no run
 * and these words as its comment, one per person and day by its id. So staff read it where they read a runner's own words, and nobody else does.
 * Taken back = the words change and `withdrawn_at` is set; the row stays, so a coach's reply to it does too. No reason is kept: an illness is for
 * whoever may see a runner's pain, and the comment is read by all the staff.
 * No imports here: the staff's page in the browser uses it too.
 */
export const DAY_REPORT_FEATURE = 'day_report' as const;
export const DID_NOT_RUN = 'לא רצתי היום';
export const DAY_REPORT_BACK = 'הדיווח ״לא רצתי היום״ בוטל';

/** The same line inside a query (`.or(...)`): every answer but these, so that they take no place under a row limit. The words hold nothing PostgREST reads as its own. */
export const NOT_DAY_REPORT_OR = `garmin_activity_id.not.is.null,comment.is.null,and(comment.neq.${DID_NOT_RUN},comment.neq.${DAY_REPORT_BACK})`;

/** Is this answer such a report. `run`: its run's number; undefined = the caller did not read it, so no. It asks for no answer and says nothing of a pain. */
export function dayReportOf(f: { run: number | null | undefined; comment?: string | null }): 'not_run' | 'cancelled' | null {
  if (f.run !== null) return null;
  return f.comment === DID_NOT_RUN ? 'not_run' : f.comment === DAY_REPORT_BACK ? 'cancelled' : null;
}
