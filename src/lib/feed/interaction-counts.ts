/**
 * KUDOS / COMMENT COUNTS — one source (round 9, task 257; after #257 and #311).
 *
 * The same run's numbers are drawn in four places: the feed card (lib/feed/context + project),
 * the run detail's kudos row (GET /api/activities/{id}/kudos), the ❤️ toggle's answer
 * (POST /api/feed/like) and the comment thread's count (/api/feed/comments). They now all read:
 *
 *   visible count   feed_items.like_count / comment_count (trigger-maintained totals) minus the
 *                   rows by test accounts this viewer may not see (lib/feed/test-account-filter)
 *   given by me     an exact feed_likes lookup for the viewer — never a search of a capped preview
 *                   list (an early giver on a run with 20+ kudos fell off it), and never the 1000-row
 *                   page of a busy feed
 *
 * The notification inbox's 👍 state (likedActivityIds) is the same feed_likes lookup by activity.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { hiddenCountsByItem, hiddenInteractorsFor } from './test-account-filter';
import { countsFromHidden, type CountRow, type VisibleCounts } from './visible-count';

export { countsFromHidden, type CountRow, type VisibleCounts };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

export interface Viewer { athleteId?: string | null; isStaff?: boolean }

/** Visible like + comment counts for each row, for this viewer (one hidden-set read, two count reads). */
export async function visibleInteractionCounts(db: Db, rows: CountRow[], viewer: Viewer, hidden?: Set<string>): Promise<Map<string, VisibleCounts>> {
  const ids = rows.map((r) => r.id);
  const h = hidden ?? await hiddenInteractorsFor(db, viewer);
  const [likes, comments] = await Promise.all([
    hiddenCountsByItem(db, 'feed_likes', ids, h),
    hiddenCountsByItem(db, 'feed_comments', ids, h),
  ]);
  return new Map(rows.map((r) => [r.id, countsFromHidden(r, likes, comments)]));
}

/** Which of these items the viewer liked — exact, uncapped. Fails closed to "not liked" on an error. */
export async function likedByViewer(db: Db, itemIds: string[], athleteId: string | null | undefined): Promise<Set<string>> {
  if (!athleteId || itemIds.length === 0) return new Set();
  const { data, error } = await db.from('feed_likes').select('feed_item_id').eq('athlete_id', athleteId).in('feed_item_id', itemIds);
  if (error) return new Set();
  return new Set(((data || []) as Array<{ feed_item_id: string }>).map((r) => String(r.feed_item_id)));
}
