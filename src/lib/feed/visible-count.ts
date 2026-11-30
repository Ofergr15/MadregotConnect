/**
 * The pure half of the one kudos/comment count source (task 257) — no DB, no server imports, so
 * the feed card's projection (lib/feed/project.ts, also bundled for the client) can use it.
 * The async half is lib/feed/interaction-counts.ts.
 */
export interface CountRow { id: string; like_count?: number | null; comment_count?: number | null }
export interface VisibleCounts { likes: number; comments: number }

/** A trigger-maintained total minus the rows this viewer can't see; never below 0. */
export function visibleCount(total: number | null | undefined, hiddenCount: number | undefined): number {
  return Math.max(0, (total ?? 0) - (hiddenCount ?? 0));
}

/** A row's visible counts given the hidden-row counts for this viewer. */
export function countsFromHidden(row: CountRow, hiddenLikes?: Map<string, number>, hiddenComments?: Map<string, number>): VisibleCounts {
  return {
    likes: visibleCount(row.like_count, hiddenLikes?.get(row.id)),
    comments: visibleCount(row.comment_count, hiddenComments?.get(row.id)),
  };
}
