import { revalidateTag } from 'next/cache';

/**
 * The tag on the two-minute cache behind GET /api/coach/roster, and the one way to drop it (staff bug 8: a
 * saved pack, availability or list came back as it was before the save for up to two minutes).
 *
 * Not in lib/cache/shared.ts on purpose: that module holds only what every MEMBER may see. This payload is the
 * whole club by name, read only after the route's own `requireStaff`, and is the same for every staff caller.
 *
 * Every writer of what the roster shows (athletes: name, picture, pack, status, approval, academy, availability,
 * a row added or gone; the coach's lists; the notification routing) calls `invalidateRoster()` after it writes.
 * `rosterCacheWriters.test.ts` scans src/ for those writes and fails on one that does not.
 */
export const ROSTER_TAG = 'coach-roster';

/** Drop it NOW (`expire: 0`), so the very next read is fresh. Never throws: the write already succeeded. */
export function invalidateRoster(): void {
  try {
    revalidateTag(ROSTER_TAG, { expire: 0 });
  } catch (err) {
    console.warn('[coach/roster] revalidateTag failed:', err instanceof Error ? err.message : err);
  }
}
