import type { SupabaseClient } from '@supabase/supabase-js';
import { mayActFor, type VerifiedCaller } from '@/lib/auth/self-or-staff';

/**
 * ROLE-AUDIT S2, by id: a run its author marked "רק אני" (`feed_items.visibility = 'private'`,
 * PATCH /api/feed/items/[id]) reads as not there to anyone but the author, staff and the super
 * user — on every route that serves a run by its activity id (details, stream, analysis, kudos)
 * and in search, not only in the feed list.
 *
 * The flag lives on the run's feed card, so the answer is "does a live card for this activity
 * say private". A failed read keeps the answer the route gave before this check (the run shows,
 * and the stats the runner hid in the share sheet stay masked by their own fail-closed read):
 * a feed_items hiccup must not turn every teammate's run into a 404. The author and staff never
 * pay the read.
 */
type Caller = Pick<VerifiedCaller, 'isSuperUser' | 'isStaff' | 'athleteId'>;

type Db = Pick<SupabaseClient, 'from'>;

export async function runPrivateFromCaller(
  db: Db,
  caller: Caller,
  activityId: string,
  ownerId: string | null | undefined,
): Promise<boolean> {
  if (ownerId && mayActFor(caller, ownerId)) return false;
  if (!ownerId && (caller.isStaff || caller.isSuperUser)) return false;
  return (await privateActivityIds(db, [activityId])).has(activityId);
}

/** Which of these activities carry a live feed card marked private. A failed read: none. */
export async function privateActivityIds(db: Db, activityIds: string[]): Promise<Set<string>> {
  if (!activityIds.length) return new Set();
  try {
    const { data, error } = await db
      .from('feed_items')
      .select('activity_id, visibility')
      .in('activity_id', activityIds)
      .is('deleted_at', null);
    if (error) return new Set();
    const out = new Set<string>();
    for (const f of (data || []) as Array<{ activity_id: string | null; visibility?: unknown }>) {
      if (f.activity_id && f.visibility === 'private') out.add(f.activity_id);
    }
    return out;
  } catch {
    return new Set();
  }
}
