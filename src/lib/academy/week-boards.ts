/**
 * D-04: GET /api/academy/week-boards — screen 7's week grid in one request instead of one
 * api/academy/week-board read per trainee (up to 40 on every open of the pane).
 *
 * The batch adds no reading of its own: each board is the single route's answer for that
 * athlete, under the same caller (its token and view-as headers), so the `mayCoach` gate,
 * the grading and the load write-through stay exactly the single route's. Who may not see
 * a trainee gets that trainee in `failed` with the status the single route gave (403),
 * never a board.
 */

/** The grid's cap (native AcademySegmentStore.boardCap). More ids → 400, not a silent cut. */
export const WEEK_BOARDS_MAX = 40;
/** Boards built at once on the server (native readBoards ran 8 requests at a time). */
export const WEEK_BOARDS_CONCURRENCY = 8;

/** `athleteIds=a,b,c` → unique, trimmed, non-empty ids in the order asked. */
export function parseAthleteIds(raw: string | null): string[] {
  const seen = new Set<string>();
  for (const part of (raw ?? '').split(',')) {
    const id = part.trim();
    if (id && !seen.has(id)) seen.add(id);
  }
  return [...seen];
}
